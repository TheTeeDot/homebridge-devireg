import * as hap from '@homebridge/hap-nodejs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeviRegHouse, type Thermostat } from '../src/api.js';
import { ThermostatAccessory } from '../src/accessory.js';
import { Alarm, Code, ControlState } from '../src/dominion.js';
import type { DeviRegPlatform } from '../src/platform.js';
import type { DeviRegConfig } from '../src/settings.js';
import { int16, packet, uint32 } from './fakeSdg.js';

const { Characteristic: C, Service: S } = hap;
const PEER = 'ab'.repeat(32);

function setup(config: Partial<DeviRegConfig> = {}) {
  const house = new DeviRegHouse('cd'.repeat(32), [{ peerId: PEER, name: 'Bathroom' }]);
  const device = house.thermostats.get(PEER)!;
  device.connected = true;
  const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
  const platform = {
    Service: S,
    Characteristic: C,
    config: { platform: 'DeviReg', ...config },
    log,
    api: { hap },
  } as unknown as DeviRegPlatform;
  const accessory = new hap.Accessory('Bathroom', hap.uuid.generate(PEER));
  const handler = new ThermostatAccessory(platform, accessory as never, device);
  return { device, accessory, handler, log };
}

function feed(device: Thermostat, ...packets: Buffer[]) {
  device.handle(Buffer.concat(packets));
}

const value = (service: hap.Service | undefined, c: typeof hap.Characteristic.On) => service!.getCharacteristic(c).value;

async function read(service: hap.Service | undefined, c: typeof hap.Characteristic.On) {
  return service!.getCharacteristic(c).handleGetRequest();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ThermostatAccessory', () => {
  it('maps the thermostat state to HomeKit', async () => {
    const { device, accessory } = setup();
    feed(
      device,
      packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])),
      packet(Code.SCHEDULER_SETPOINT_COMFORT, int16(2200)),
      packet(Code.HEATING_TEMPERATURE_ROOM, int16(2150)),
      packet(Code.HEATING_TEMPERATURE_FLOOR, int16(2400)),
      packet(Code.SYSTEM_WIZARD_INFO, Buffer.from([5, 1, 1, 0, 0, 40])),
      packet(Code.SYSTEM_HEATING_INFO, Buffer.from([1])),
      packet(Code.GLOBAL_SERIALNUMBER, uint32(987654)),
      packet(Code.GLOBAL_SOFTWAREREVISION, Buffer.from([127, 1])),
    );
    const thermostat = accessory.getService(S.Thermostat);
    expect(value(thermostat, C.TargetHeatingCoolingState)).toBe(C.TargetHeatingCoolingState.AUTO);
    expect(value(thermostat, C.CurrentHeatingCoolingState)).toBe(C.CurrentHeatingCoolingState.HEAT);
    expect(value(thermostat, C.TargetTemperature)).toBe(22);
    // Regulates on the floor sensor, so that is the current temperature
    expect(value(thermostat, C.CurrentTemperature)).toBe(24);
    expect(value(accessory.getServiceById(S.TemperatureSensor, 'floor'), C.CurrentTemperature)).toBe(24);
    expect(accessory.getServiceById(S.TemperatureSensor, 'room')).toBeUndefined();
    const info = accessory.getService(S.AccessoryInformation)!;
    expect(info.getCharacteristic(C.SerialNumber).value).toBe('987654');
    expect(info.getCharacteristic(C.FirmwareRevision).value).toBe('1.127');
    expect(info.getCharacteristic(C.Manufacturer).value).toBe('Danfoss');

    feed(device, packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.MANUAL])), packet(Code.SCHEDULER_SETPOINT_MANUAL, int16(1950)));
    expect(value(thermostat, C.TargetHeatingCoolingState)).toBe(C.TargetHeatingCoolingState.HEAT);
    expect(value(thermostat, C.TargetTemperature)).toBe(19.5);

    feed(device, packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.OFF])));
    expect(value(thermostat, C.TargetHeatingCoolingState)).toBe(C.TargetHeatingCoolingState.OFF);
    expect(value(thermostat, C.CurrentHeatingCoolingState)).toBe(C.CurrentHeatingCoolingState.OFF);
    expect(await read(thermostat, C.TargetTemperature)).toBe(19.5);

    feed(device, packet(Code.SYSTEM_ALARM_INFO, Buffer.from([Alarm.SHORT_CIRCUITED])));
    expect(value(accessory.getServiceById(S.TemperatureSensor, 'floor'), C.StatusFault)).toBe(C.StatusFault.GENERAL_FAULT);
  });

  it('answers No Response before the first report and once unreachable, not during a short drop', async () => {
    const { device, accessory } = setup();
    const thermostat = accessory.getService(S.Thermostat);
    await expect(read(thermostat, C.CurrentTemperature)).rejects.toBe(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    feed(
      device,
      packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])),
      packet(Code.HEATING_TEMPERATURE_FLOOR, int16(2340)),
    );
    device.connected = false;
    await expect(read(thermostat, C.CurrentTemperature)).resolves.toBeCloseTo(23.4);
    device.reachable = false;
    (device as unknown as { notify(): void }).notify();
    await expect(read(thermostat, C.CurrentTemperature)).rejects.toBe(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    // Pushed to Home at once, not only on its next read
    expect(accessory.getServiceById(S.TemperatureSensor, 'floor')!.getCharacteristic(C.CurrentTemperature).statusCode).toBe(
      hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
    );
  });

  it('sends mode changes, but not when HomeKit already shows that mode', async () => {
    const { device, accessory } = setup();
    feed(device, packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.VACATION])));
    const setMode = vi.spyOn(device, 'setMode').mockImplementation(() => undefined);
    const target = accessory.getService(S.Thermostat)!.getCharacteristic(C.TargetHeatingCoolingState);
    // Vacation shows as Auto; tapping Auto must not cancel it
    await target.handleSetRequest(C.TargetHeatingCoolingState.AUTO);
    expect(setMode).not.toHaveBeenCalled();
    await target.handleSetRequest(C.TargetHeatingCoolingState.HEAT);
    expect(setMode).toHaveBeenLastCalledWith('manual');
    await target.handleSetRequest(C.TargetHeatingCoolingState.OFF);
    expect(setMode).toHaveBeenLastCalledWith('off');
  });

  it('debounces setpoint changes', async () => {
    vi.useFakeTimers();
    const { device, accessory } = setup();
    feed(device, packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.MANUAL])), packet(Code.SCHEDULER_SETPOINT_MANUAL, int16(2000)));
    const setTarget = vi.spyOn(device, 'setTargetTemperature').mockImplementation(() => undefined);
    const target = accessory.getService(S.Thermostat)!.getCharacteristic(C.TargetTemperature);
    await target.handleSetRequest(21);
    await target.handleSetRequest(21.3);
    await target.handleSetRequest(22.2);
    expect(await target.handleGetRequest()).toBe(22);
    expect(setTarget).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(setTarget).toHaveBeenCalledTimes(1);
    expect(setTarget).toHaveBeenCalledWith(22);
  });

  it('adds and removes optional services from the config', async () => {
    const { device, accessory } = setup({
      floorSensor: false,
      roomSensor: true,
      windowSensor: true,
      vacationSwitch: true,
      frostProtectionSwitch: true,
    });
    expect(accessory.getServiceById(S.TemperatureSensor, 'floor')).toBeUndefined();
    feed(
      device,
      packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.PAUSE])),
      packet(Code.HEATING_TEMPERATURE_ROOM, int16(1800)),
      packet(Code.SYSTEM_INFO_WINDOW_OPEN_DETECTION, Buffer.from([1])),
    );
    expect(value(accessory.getServiceById(S.TemperatureSensor, 'room'), C.CurrentTemperature)).toBe(18);
    expect(value(accessory.getServiceById(S.ContactSensor, 'window'), C.ContactSensorState)).toBe(
      C.ContactSensorState.CONTACT_NOT_DETECTED,
    );
    expect(value(accessory.getServiceById(S.Switch, 'frost'), C.On)).toBe(true);
    expect(value(accessory.getServiceById(S.Switch, 'vacation'), C.On)).toBe(false);

    const setMode = vi.spyOn(device, 'setMode').mockImplementation(() => undefined);
    await accessory.getServiceById(S.Switch, 'vacation')!.getCharacteristic(C.On).handleSetRequest(true);
    expect(setMode).toHaveBeenLastCalledWith('vacation');
    await accessory.getServiceById(S.Switch, 'frost')!.getCharacteristic(C.On).handleSetRequest(false);
    expect(setMode).toHaveBeenLastCalledWith('schedule');
  });
});
