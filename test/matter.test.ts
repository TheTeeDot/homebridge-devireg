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

async function setup(config: Partial<DeviRegConfig> = {}, heaterPower?: number) {
  const house = new DeviRegHouse('cd'.repeat(32), [{ peerId: PEER, name: 'Bathroom', heaterPower }]);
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
    const { accessory } = await setup({ roomSensor: true, windowSensor: true, vacationSwitch: true, groupExtras: true });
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

  it('publishes the extras as separate accessories by default', async () => {
    const house = new DeviRegHouse('cd'.repeat(32), [{ peerId: PEER, name: 'Bathroom' }]);
    const device = house.thermostats.get(PEER)!;
    device.connected = true;
    const { matter, mock, registered } = fakeMatter();
    const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
    const handler = new MatterThermostat(matter, { platform: 'DeviReg', frostProtectionSwitch: true }, device, log);
    await handler.register();
    expect(registered.map((a) => [a.displayName, a.deviceType, a.parts])).toEqual([
      ['Bathroom', 'Thermostat', undefined],
      ['Bathroom Floor', 'TemperatureSensor', undefined],
      ['Bathroom Frost protection', 'OnOffOutlet', undefined],
    ]);
    expect(handler.uuids).toEqual(registered.map((a) => a.UUID));
    expect(new Set(handler.uuids).size).toBe(3);

    feed(
      device,
      packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])),
      packet(Code.HEATING_TEMPERATURE_FLOOR, int16(2340)),
    );
    expect(mock.updateAccessoryState).toHaveBeenCalledWith(registered[1].UUID, 'temperatureMeasurement', { measuredValue: 2340 });
    const setMode = vi.spyOn(device, 'setMode').mockImplementation(() => undefined);
    await registered[2].handlers!.onOff!.on!(undefined as never, {} as never);
    expect(setMode).toHaveBeenLastCalledWith('pause');
  });

  it('pushes thermostat state', async () => {
    const { device, mock } = await setup({ groupExtras: true });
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

  it('reports estimated power and energy', async () => {
    vi.useFakeTimers();
    const { device, accessory, mock } = await setup();
    // Nothing known yet: the clusters are there, with no reading
    expect(accessory.clusters!.electricalPowerMeasurement).toMatchObject({ activePower: null });
    expect(accessory.clusters!.electricalEnergyMeasurement).toMatchObject({ cumulativeEnergyImported: null });
    expect((accessory.clusters!.electricalEnergyMeasurement as { accuracy: { measured: boolean } }).accuracy.measured).toBe(false);

    const calls = (cluster: string) =>
      (mock.updateAccessoryState.mock.calls as unknown[][]).filter((call) => call[1] === cluster).map((call) => call[2]);
    // 1000 W heater (40 x 25 W), heating, 1 hour of on-time so far
    feed(
      device,
      packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])),
      packet(Code.SYSTEM_WIZARD_INFO, Buffer.from([5, 1, 1, 0, 0, 40])),
      packet(Code.SYSTEM_HEATING_INFO, Buffer.from([1])),
      packet(Code.SYSTEM_RUNTIME_INFO_RELAY_ON_TIME, uint32(3_600)),
    );
    expect(calls('electricalPowerMeasurement').at(-1)).toEqual({ activePower: 1_000_000 });
    expect(calls('electricalEnergyMeasurement')).toEqual([
      { cumulativeEnergyImported: expect.objectContaining({ energy: 1_000_000 }) },
    ]);

    // More on-time within a minute is held back, then sent
    feed(device, packet(Code.SYSTEM_RUNTIME_INFO_RELAY_ON_TIME, uint32(3_636)));
    expect(calls('electricalEnergyMeasurement')).toHaveLength(1);
    vi.advanceTimersByTime(60_000);
    expect(calls('electricalEnergyMeasurement').at(-1)).toEqual({
      cumulativeEnergyImported: expect.objectContaining({ energy: 1_010_000 }),
    });

    // A lower total is never sent; heating off means no power draw
    feed(device, packet(Code.SYSTEM_RUNTIME_INFO_RELAY_ON_TIME, uint32(10)), packet(Code.SYSTEM_HEATING_INFO, Buffer.from([0])));
    vi.advanceTimersByTime(120_000);
    expect(calls('electricalEnergyMeasurement')).toHaveLength(2);
    expect(calls('electricalPowerMeasurement').at(-1)).toEqual({ activePower: 0 });
  });

  it('asks for the heater on-time once a minute', async () => {
    const { device } = await setup();
    const sent: Buffer[] = [];
    const tunnel = { send: (data: Buffer) => sent.push(data) };
    const internals = device as unknown as { lastPacket: number; lastOnTimePoll: number; watchdog(t: unknown): void };
    internals.lastPacket = Date.now();
    internals.lastOnTimePoll = Date.now() - 60_000;
    internals.watchdog(tunnel);
    internals.watchdog(tunnel);
    expect(sent.map((b) => b.toString('hex'))).toEqual(['0105317200']);
  });

  it('uses the configured heater power for an external relay, and can leave energy out', async () => {
    const { device, mock } = await setup({}, 2_000);
    feed(
      device,
      packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])),
      packet(Code.SYSTEM_WIZARD_INFO, Buffer.from([5, 1, 1, 0, 0, 255])),
      packet(Code.SYSTEM_HEATING_INFO, Buffer.from([1])),
    );
    expect(mock.updateAccessoryState).toHaveBeenCalledWith(expect.any(String), 'electricalPowerMeasurement', { activePower: 2_000_000 });

    const off = await setup({ energy: false });
    expect(off.accessory.clusters!.electricalPowerMeasurement).toBeUndefined();
    feed(off.device, packet(Code.SYSTEM_HEATING_INFO, Buffer.from([1])));
    const clusters = (off.mock.updateAccessoryState.mock.calls as unknown[][]).map((call) => call[1]);
    expect(clusters).not.toContain('electricalPowerMeasurement');
  });

  it('shows a thermostat that stays offline as unreachable, then restores it', async () => {
    vi.useFakeTimers();
    const house = new DeviRegHouse('cd'.repeat(32), [{ peerId: PEER, name: 'Bathroom' }]);
    const device = house.thermostats.get(PEER)!;
    const { matter, mock, registered } = fakeMatter();
    const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
    const deviceLog = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
    (device as unknown as { log: typeof deviceLog }).log = deviceLog;
    const handler = new MatterThermostat(matter, { platform: 'DeviReg' }, device, log);
    const internals = device as unknown as { closeTunnel(): void; cameBack(): void; notify(): void };
    device.connected = true;
    await handler.register();
    feed(
      device,
      packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])),
      packet(Code.HEATING_TEMPERATURE_FLOOR, int16(2340)),
    );
    const calls = () => mock.updateAccessoryState.mock.calls as unknown[][];
    const reachability = () => calls().filter((c) => c[1] === 'bridgedDeviceBasicInformation').map((c) => [c[0], c[2]]);

    // A short drop changes nothing
    internals.closeTunnel();
    vi.advanceTimersByTime(119_000);
    expect(device.reachable).toBe(true);
    expect(reachability()).toEqual([]);

    vi.advanceTimersByTime(1_000);
    expect(device.reachable).toBe(false);
    expect(deviceLog.warn).toHaveBeenCalledTimes(1);
    expect(deviceLog.warn.mock.calls[0][0]).toContain('offline for 2 min');
    // Thermostat and its floor sensor accessory both go unreachable, readings cleared
    expect(reachability()).toEqual([
      [registered[0].UUID, { reachable: false }],
      [registered[1].UUID, { reachable: false }],
    ]);
    expect(calls()).toContainEqual([registered[0].UUID, 'thermostat', { localTemperature: null, thermostatRunningState: { heat: false } }]);
    expect(calls()).toContainEqual([registered[1].UUID, 'temperatureMeasurement', { measuredValue: null }]);

    // Back: reachable again and the readings are sent again
    mock.updateAccessoryState.mockClear();
    device.connected = true;
    internals.cameBack();
    internals.notify();
    expect(device.reachable).toBe(true);
    expect(deviceLog.info.mock.calls.at(-1)![0]).toContain('back online after 2 min');
    expect(reachability()).toEqual([
      [registered[0].UUID, { reachable: true }],
      [registered[1].UUID, { reachable: true }],
    ]);
    expect(calls()).toContainEqual([registered[1].UUID, 'temperatureMeasurement', { measuredValue: 2340 }]);
  });

  it('waits the configured time before going unreachable', async () => {
    vi.useFakeTimers();
    const { device } = await setup();
    device.offlineGrace = 30_000;
    (device as unknown as { closeTunnel(): void }).closeTunnel();
    vi.advanceTimersByTime(30_000);
    expect(device.reachable).toBe(false);
  });

  it('never lets a rejected update escape', async () => {
    const { device, mock } = await setup();
    mock.updateAccessoryState.mockRejectedValue(new Error('Matter is not running'));
    mock.updatePlatformAccessories.mockImplementation(() => {
      throw new Error('gone');
    });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      feed(
        device,
        packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])),
        packet(Code.GLOBAL_SERIALNUMBER, uint32(42)),
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      process.off('unhandledRejection', unhandled);
    }
    expect(mock.updateAccessoryState).toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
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
    const { device, accessory } = await setup({ frostProtectionSwitch: true, groupExtras: true });
    feed(device, packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])));
    device.connected = false;
    const frost = accessory.parts!.find((p) => p.id === 'frost')!;
    await expect(frost.handlers!.onOff!.on!(undefined as never, {} as never)).rejects.toBeInstanceOf(Busy);
  });
});
