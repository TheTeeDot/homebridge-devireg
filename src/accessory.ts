import type { CharacteristicValue, PlatformAccessory, Service, WithUUID } from 'homebridge';

import { DeviRegError, type Mode, showsAsOff, type Thermostat } from './api.js';
import { Alarm, Code } from './dominion.js';
import type { DeviRegPlatform } from './platform.js';
import { MAX_TEMP, MIN_TEMP, TEMP_STEP } from './settings.js';

// HomeKit TargetHeatingCoolingState values
const OFF = 0;
const HEAT = 1;
const AUTO = 3;

/** Wait for the HomeKit slider to settle before sending a setpoint. */
const SETPOINT_DEBOUNCE = 750;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The HomeKit side of one DEVIreg Smart thermostat. */
export class ThermostatAccessory {
  private readonly thermostat: Service;
  private readonly floorSensor?: Service;
  private readonly roomSensor?: Service;
  private readonly windowSensor?: Service;
  private readonly vacationSwitch?: Service;
  private readonly frostSwitch?: Service;
  private pendingTarget: { value: number; timer: NodeJS.Timeout } | null = null;
  private displayUnits = 0;

  constructor(
    private readonly platform: DeviRegPlatform,
    private readonly accessory: PlatformAccessory,
    private readonly device: Thermostat,
  ) {
    const { Service: S, Characteristic: C } = platform;
    const config = platform.config;

    accessory
      .getService(S.AccessoryInformation)!
      .setCharacteristic(C.Manufacturer, 'Danfoss')
      .setCharacteristic(C.Model, 'DEVIreg Smart')
      .setCharacteristic(C.SerialNumber, device.peerId.slice(0, 16));

    this.thermostat = accessory.getService(S.Thermostat) ?? accessory.addService(S.Thermostat, device.name);
    this.thermostat.setPrimaryService(true);
    this.thermostat.getCharacteristic(C.CurrentHeatingCoolingState).onGet(() => this.currentState());
    this.thermostat
      .getCharacteristic(C.TargetHeatingCoolingState)
      .setProps({ validValues: [OFF, HEAT, AUTO] })
      .onGet(() => this.targetState())
      .onSet((value) => this.setTargetState(value));
    this.thermostat
      .getCharacteristic(C.CurrentTemperature)
      .setProps({ minValue: -50, maxValue: 100, minStep: 0.1 })
      .onGet(() => this.reading(device.regulatedTemperature));
    this.thermostat
      .getCharacteristic(C.TargetTemperature)
      .setProps({ minValue: MIN_TEMP, maxValue: MAX_TEMP, minStep: TEMP_STEP })
      .onGet(() => this.targetTemperature())
      .onSet((value) => this.setTargetTemperature(value));
    this.thermostat
      .getCharacteristic(C.TemperatureDisplayUnits)
      .onGet(() => this.displayUnits)
      .onSet((value) => {
        // The thermostat itself always works in Celsius; keep HomeKit's choice
        this.displayUnits = Number(value);
      });

    this.floorSensor = this.optionalService(config.floorSensor ?? true, S.TemperatureSensor, 'Floor temperature', 'floor');
    this.roomSensor = this.optionalService(config.roomSensor ?? false, S.TemperatureSensor, 'Room temperature', 'room');
    for (const [sensor, read] of [
      [this.floorSensor, () => device.floorTemperature],
      [this.roomSensor, () => device.roomTemperature],
    ] as const) {
      sensor
        ?.getCharacteristic(C.CurrentTemperature)
        .setProps({ minValue: -50, maxValue: 100, minStep: 0.1 })
        .onGet(() => this.reading(read()));
    }
    this.floorSensor?.getCharacteristic(C.StatusFault).onGet(() => this.fault());

    this.windowSensor = this.optionalService(config.windowSensor ?? false, S.ContactSensor, 'Window', 'window');
    this.windowSensor?.getCharacteristic(C.ContactSensorState).onGet(() => this.windowState());

    this.vacationSwitch = this.optionalService(config.vacationSwitch ?? false, S.Switch, 'Vacation', 'vacation');
    this.vacationSwitch
      ?.getCharacteristic(C.On)
      .onGet(() => this.modeIs('vacation'))
      .onSet((value) => this.setSpecialMode('vacation', Boolean(value)));

    this.frostSwitch = this.optionalService(config.frostProtectionSwitch ?? false, S.Switch, 'Frost protection', 'frost');
    this.frostSwitch
      ?.getCharacteristic(C.On)
      .onGet(() => this.modeIs('pause'))
      .onSet((value) => this.setSpecialMode('pause', Boolean(value)));

    device.on('update', () => this.refresh());
  }

  /** Add or remove an optional service so the accessory matches the config. */
  private optionalService(
    enabled: boolean,
    type: WithUUID<typeof Service>,
    name: string,
    subtype: string,
  ): Service | undefined {
    const existing = this.accessory.getServiceById(type, subtype);
    if (!enabled) {
      if (existing) {
        this.accessory.removeService(existing);
      }
      return undefined;
    }
    if (existing) {
      return existing;
    }
    const service = this.accessory.addService(type, `${this.device.name} ${name}`, subtype);
    service.addOptionalCharacteristic(this.platform.Characteristic.ConfiguredName);
    service.setCharacteristic(this.platform.Characteristic.ConfiguredName, `${this.device.name} ${name}`);
    return service;
  }

  // Reads

  /** Reads answer No Response once the thermostat is unreachable, or before it has reported. */
  private ensureConnected(): void {
    if (!this.device.reachable || this.device.mode === undefined) {
      throw new this.platform.api.hap.HapStatusError(this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
  }

  private reading(value: number | null | undefined): number {
    this.ensureConnected();
    return value ?? 0;
  }

  private currentState(): number {
    this.ensureConnected();
    return !showsAsOff(this.device.mode) && this.device.heating ? HEAT : OFF;
  }

  private targetState(): number {
    this.ensureConnected();
    return this.hkTargetState();
  }

  private hkTargetState(): number {
    switch (this.device.mode) {
      case 'off':
      case 'pause':
        return OFF;
      case 'manual':
        return HEAT;
      default:
        // The schedule and its temporary overrides (vacation, at home)
        return AUTO;
    }
  }

  private targetTemperature(): number {
    this.ensureConnected();
    return this.hkTargetTemperature();
  }

  private hkTargetTemperature(): number {
    if (this.pendingTarget) {
      return this.pendingTarget.value;
    }
    const target =
      showsAsOff(this.device.mode)
        ? this.device.get<number | null>(Code.SCHEDULER_SETPOINT_MANUAL)
        : this.device.targetTemperature;
    return clamp(target ?? 20, MIN_TEMP, MAX_TEMP);
  }

  private fault(): number {
    this.ensureConnected();
    return this.hkFault();
  }

  private hkFault(): number {
    const { GENERAL_FAULT: FAULT, NO_FAULT } = this.platform.Characteristic.StatusFault;
    return this.device.alarms & (Alarm.DISCONNECTED | Alarm.SHORT_CIRCUITED | Alarm.OVERHEAT | Alarm.UNRECOVERABLE)
      ? FAULT
      : NO_FAULT;
  }

  private windowState(): number {
    this.ensureConnected();
    return this.hkWindowState();
  }

  private hkWindowState(): number {
    const { CONTACT_DETECTED, CONTACT_NOT_DETECTED } = this.platform.Characteristic.ContactSensorState;
    return this.device.get<boolean>(Code.SYSTEM_INFO_WINDOW_OPEN_DETECTION) ? CONTACT_NOT_DETECTED : CONTACT_DETECTED;
  }

  private modeIs(mode: Mode): boolean {
    this.ensureConnected();
    return this.device.mode === mode;
  }

  // Writes

  private run(action: () => void): void {
    try {
      action();
    } catch (err) {
      this.platform.log.warn(`${this.device.name}: ${(err as Error).message}`);
      if (err instanceof DeviRegError) {
        throw new this.platform.api.hap.HapStatusError(this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      }
      throw err;
    }
  }

  private setTargetState(value: CharacteristicValue): void {
    const wanted = Number(value);
    if (wanted === this.hkTargetState()) {
      // Already there; don't cancel a vacation that HomeKit shows as Auto, or a pause shown as Off
      return;
    }
    const offMode: Mode = this.platform.config.offMode === 'pause' ? 'pause' : 'off';
    const mode: Mode = wanted === OFF ? offMode : wanted === HEAT ? 'manual' : 'schedule';
    this.platform.log.info(`${this.device.name}: mode ${mode}`);
    this.run(() => this.device.setMode(mode));
  }

  private setTargetTemperature(value: CharacteristicValue): void {
    this.ensureConnected();
    const temperature = clamp(Math.round(Number(value) / TEMP_STEP) * TEMP_STEP, MIN_TEMP, MAX_TEMP);
    if (this.pendingTarget) {
      clearTimeout(this.pendingTarget.timer);
    }
    const timer = setTimeout(() => {
      this.pendingTarget = null;
      if (this.device.targetTemperature === temperature && !showsAsOff(this.device.mode)) {
        return;
      }
      try {
        this.platform.log.info(`${this.device.name}: target ${temperature} °C`);
        this.device.setTargetTemperature(temperature);
      } catch (err) {
        this.platform.log.warn(`${this.device.name}: could not set the temperature: ${(err as Error).message}`);
        this.refresh();
      }
    }, SETPOINT_DEBOUNCE);
    this.pendingTarget = { value: temperature, timer };
  }

  private setSpecialMode(mode: Mode, on: boolean): void {
    if (on === (this.device.mode === mode)) {
      return;
    }
    this.platform.log.info(`${this.device.name}: ${mode} ${on ? 'on' : 'off'}`);
    this.run(() => this.device.setMode(on ? mode : 'schedule'));
  }

  // Pushed updates

  private refresh(): void {
    const C = this.platform.Characteristic;
    const d = this.device;
    const info = this.accessory.getService(this.platform.Service.AccessoryInformation)!;
    if (d.serialNumber) {
      info.updateCharacteristic(C.SerialNumber, d.serialNumber);
    }
    if (d.firmware) {
      info.updateCharacteristic(C.FirmwareRevision, d.firmware);
    }
    if (d.hardware) {
      info.updateCharacteristic(C.HardwareRevision, d.hardware);
    }

    if (!d.reachable) {
      // Show No Response now, not only when Home next reads
      const noResponse = new this.platform.api.hap.HapStatusError(
        this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
      );
      this.thermostat.updateCharacteristic(C.CurrentTemperature, noResponse);
      this.floorSensor?.updateCharacteristic(C.CurrentTemperature, noResponse);
      this.roomSensor?.updateCharacteristic(C.CurrentTemperature, noResponse);
      this.windowSensor?.updateCharacteristic(C.ContactSensorState, noResponse);
      this.vacationSwitch?.updateCharacteristic(C.On, noResponse);
      this.frostSwitch?.updateCharacteristic(C.On, noResponse);
      return;
    }
    if (!d.connected) {
      // Briefly offline: keep showing the last values
      return;
    }

    const update = (service: Service | undefined, characteristic: WithUUID<new () => unknown>, value: unknown) => {
      if (service && value !== undefined && value !== null) {
        service.updateCharacteristic(characteristic as never, value as CharacteristicValue);
      }
    };
    update(this.thermostat, C.CurrentHeatingCoolingState, !showsAsOff(d.mode) && d.heating ? HEAT : OFF);
    if (d.mode !== undefined) {
      update(this.thermostat, C.TargetHeatingCoolingState, this.hkTargetState());
      update(this.thermostat, C.TargetTemperature, this.hkTargetTemperature());
    }
    update(this.thermostat, C.CurrentTemperature, d.regulatedTemperature);
    update(this.floorSensor, C.CurrentTemperature, d.floorTemperature);
    update(this.floorSensor, C.StatusFault, this.hkFault());
    update(this.roomSensor, C.CurrentTemperature, d.roomTemperature);
    update(this.windowSensor, C.ContactSensorState, this.hkWindowState());
    update(this.vacationSwitch, C.On, d.mode === 'vacation');
    update(this.frostSwitch, C.On, d.mode === 'pause');
  }
}
