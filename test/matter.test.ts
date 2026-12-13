import * as hap from '@homebridge/hap-nodejs';
import type { API, MatterAccessory } from 'homebridge';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeviRegHouse } from '../src/api.js';
import { Code, ControlState } from '../src/dominion.js';
import { MatterThermostat, SYSTEM_MODE_HEAT, SYSTEM_MODE_OFF } from '../src/matter.js';
import type { DeviRegConfig } from '../src/settings.js';
import { int16, packet, uint32 } from './fakeSdg.js';

const PEER = 'ab'.repeat(32);

class Busy extends Error {}

function fakeMatter() {
  const registered: MatterAccessory[] = [];
  const matter = {
    uuid: hap.uuid,
    deviceTypes: {
      Thermostat: 'Thermostat',
      TemperatureSensor: 'TemperatureSensor',
      ContactSensor: 'ContactSensor',
      OnOffOutlet: 'OnOffOutlet',
    },
    status: { Busy },
    registerPlatformAccessories: vi.fn(async (_plugin: string, _platform: string, accessories: MatterAccessory[]) => {
      registered.push(...accessories);
    }),
    updatePlatformAccessories: vi.fn(async () => undefined),
    updateAccessoryState: vi.fn(async () => undefined),
  };
  return { matter: matter as unknown as NonNullable<API['matter']>, mock: matter, registered };
}

async function setup(config: Partial<DeviRegConfig> = {}) {
  const house = new DeviRegHouse('cd'.repeat(32), [{ peerId: PEER, name: 'Bathroom' }]);
  const device = house.thermostats.get(PEER)!;
  device.connected = true;
  const { matter, mock, registered } = fakeMatter();
  const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
  const handler = new MatterThermostat(matter, { platform: 'DeviReg', ...config }, device, log);
  await handler.register();
  return { device, mock, accessory: registered[0], handler };
}

function feed(device: ReturnType<DeviRegHouse['thermostats']['get']> & object, ...packets: Buffer[]) {
  device.handle(Buffer.concat(packets));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('MatterThermostat', () => {
  it('registers a heating-only thermostat with its parts', async () => {
    const { accessory } = await setup({ roomSensor: true, windowSensor: true, vacationSwitch: true });
    expect(accessory.deviceType).toBe('Thermostat');
    expect(accessory.manufacturer).toBe('Danfoss');
    expect(accessory.clusters?.thermostat).toMatchObject({
      controlSequenceOfOperation: 2,
      minHeatSetpointLimit: 500,
      maxHeatSetpointLimit: 3500,
    });
    expect(accessory.clusters?.thermostat).not.toHaveProperty('occupiedCoolingSetpoint');
    expect(accessory.parts?.map((p) => p.id)).toEqual(['floor', 'room', 'window', 'vacation']);
  });

  it('pushes thermostat state', async () => {
    const { device, mock } = await setup();
    feed(
      device,
      packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])),
      packet(Code.SCHEDULER_SETPOINT_COMFORT, int16(2200)),
      packet(Code.HEATING_TEMPERATURE_ROOM, int16(2150)),
      packet(Code.HEATING_TEMPERATURE_FLOOR, int16(2400)),
      packet(Code.SYSTEM_HEATING_INFO, Buffer.from([1])),
      packet(Code.GLOBAL_SERIALNUMBER, uint32(987654)),
      packet(Code.GLOBAL_SOFTWAREREVISION, Buffer.from([127, 1])),
    );
    expect(mock.updateAccessoryState).toHaveBeenCalledWith(expect.any(String), 'thermostat', {
      localTemperature: 2150,
      occupiedHeatingSetpoint: 2200,
      systemMode: SYSTEM_MODE_HEAT,
      thermostatRunningState: { heat: true },
    });
    expect(mock.updateAccessoryState).toHaveBeenCalledWith(
      expect.any(String),
      'temperatureMeasurement',
      { measuredValue: 2400 },
      'floor',
    );
    expect(mock.updatePlatformAccessories).toHaveBeenLastCalledWith([
      expect.objectContaining({ serialNumber: '987654', firmwareRevision: '1.127' }),
    ]);

    // Only changes are sent again
    mock.updateAccessoryState.mockClear();
    feed(device, packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.OFF])));
    expect(mock.updateAccessoryState).toHaveBeenCalledTimes(1);
    expect(mock.updateAccessoryState).toHaveBeenCalledWith(
      expect.any(String),
      'thermostat',
      expect.objectContaining({ systemMode: SYSTEM_MODE_OFF, thermostatRunningState: { heat: false } }),
    );
  });

  it('turns the thermostat off and back on to the configured mode', async () => {
    const { device, accessory } = await setup({ heatMode: 'manual' });
    feed(device, packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])));
    const setMode = vi.spyOn(device, 'setMode').mockImplementation(() => undefined);
    const thermostat = accessory.handlers!.thermostat!;
    await thermostat.systemModeChange!({ systemMode: SYSTEM_MODE_HEAT, oldSystemMode: SYSTEM_MODE_HEAT }, {} as never);
    expect(setMode).not.toHaveBeenCalled();
    await thermostat.systemModeChange!({ systemMode: SYSTEM_MODE_OFF, oldSystemMode: SYSTEM_MODE_HEAT }, {} as never);
    expect(setMode).toHaveBeenLastCalledWith('off');
    feed(device, packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.OFF])));
    await thermostat.systemModeChange!({ systemMode: SYSTEM_MODE_HEAT, oldSystemMode: SYSTEM_MODE_OFF }, {} as never);
    expect(setMode).toHaveBeenLastCalledWith('manual');
  });

  it('shows pause as Off and can turn off to pause', async () => {
    const { device, accessory, mock } = await setup({ offMode: 'pause' });
    feed(
      device,
      packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.PAUSE])),
      packet(Code.SCHEDULER_SETPOINT_FROST_PROTECTION, int16(500)),
      packet(Code.SCHEDULER_SETPOINT_MANUAL, int16(2200)),
    );
    // The slider keeps the manual setpoint, not the 5 °C frost setpoint
    const thermostatUpdates = (mock.updateAccessoryState.mock.calls as unknown[][]).filter((call) => call[1] === 'thermostat');
    expect(thermostatUpdates.at(-1)).toEqual([
      expect.any(String),
      'thermostat',
      expect.objectContaining({ systemMode: SYSTEM_MODE_OFF, occupiedHeatingSetpoint: 2200 }),
    ]);
    const setMode = vi.spyOn(device, 'setMode').mockImplementation(() => undefined);
    const thermostat = accessory.handlers!.thermostat!;
    await thermostat.systemModeChange!({ systemMode: SYSTEM_MODE_OFF, oldSystemMode: SYSTEM_MODE_OFF }, {} as never);
    expect(setMode).not.toHaveBeenCalled();
    await thermostat.systemModeChange!({ systemMode: SYSTEM_MODE_HEAT, oldSystemMode: SYSTEM_MODE_OFF }, {} as never);
    expect(setMode).toHaveBeenLastCalledWith('schedule');
    feed(device, packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])));
    await thermostat.systemModeChange!({ systemMode: SYSTEM_MODE_OFF, oldSystemMode: SYSTEM_MODE_HEAT }, {} as never);
    expect(setMode).toHaveBeenLastCalledWith('pause');
  });

  it('debounces setpoint changes', async () => {
    vi.useFakeTimers();
    const { device, accessory } = await setup();
    feed(device, packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])), packet(Code.SCHEDULER_SETPOINT_COMFORT, int16(2000)));
    const setTarget = vi.spyOn(device, 'setTargetTemperature').mockImplementation(() => undefined);
    const thermostat = accessory.handlers!.thermostat!;
    for (const value of [2100, 2150, 2240]) {
      await thermostat.occupiedHeatingSetpointChange!({ occupiedHeatingSetpoint: value, oldOccupiedHeatingSetpoint: 2000 }, {} as never);
    }
    expect(setTarget).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(setTarget).toHaveBeenCalledTimes(1);
    expect(setTarget).toHaveBeenCalledWith(22.5);
  });

  it('reports a disconnected thermostat as busy', async () => {
    const { device, accessory } = await setup({ frostProtectionSwitch: true });
    feed(device, packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])));
    device.connected = false;
    const frost = accessory.parts!.find((p) => p.id === 'frost')!;
    await expect(frost.handlers!.onOff!.on!(undefined as never, {} as never)).rejects.toBeInstanceOf(Busy);
  });
});
