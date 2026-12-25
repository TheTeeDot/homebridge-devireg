import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import net from 'node:net';
import nacl from 'tweetnacl';

import {
  AppClosedConnection,
  CannotConnect,
  DeviRegError,
  DeviRegHouse,
  KeyNotAccepted,
  checkThermostats,
  pair,
  parseDeviConfig,
} from '../src/api.js';
import * as dominion from '../src/dominion.js';
import { Code, ControlMode, ControlState } from '../src/dominion.js';
import { xsalsa20Xor } from '../src/sdg/crypto.js';
import { Grid, generatePrivateKey, timing } from '../src/sdg/grid.js';
import { ProtocolError } from '../src/sdg/errors.js';
import * as proto from '../src/sdg/proto.js';
import { type Log } from '../src/sdg/log.js';
import { FakeGrid, FakeIosPhone, FakePhone, FakeThermostat, int16, packet, uint32 } from './fakeSdg.js';

const original = { ...timing, configRetryDelays: [...timing.configRetryDelays] };
afterEach(() => {
  Object.assign(timing, original, { configRetryDelays: [...original.configRetryDelays] });
  vi.restoreAllMocks();
});

function recordingLog(): Log & { lines: string[] } {
  const lines: string[] = [];
  const add = (message: string) => lines.push(message);
  return { lines, debug: add, info: add, warn: add, error: add };
}

describe('crypto and encoding', () => {
  it('xsalsa20 matches NaCl secretbox keystream', () => {
    // secretbox = Poly1305 tag + (message XOR keystream[32:]), so prefixing
    // 32 zero bytes exposes keystream bytes 32..63.
    const key = generatePrivateKey();
    const nonce = Buffer.from(nacl.randomBytes(24));
    const expected = Buffer.from(nacl.secretbox(new Uint8Array(64), nonce, key)).subarray(16);
    const ours = xsalsa20Xor(Buffer.alloc(96), nonce, key).subarray(32);
    expect(ours.equals(expected)).toBe(true);
  });

  it('round-trips protobuf fields', () => {
    const data = proto.encode([
      [1, proto.FIXED32, 0xf09d8c95],
      [2, proto.VARINT, 300],
      [4, proto.LENGTH, Buffer.from([0, 1])],
      [5, proto.LENGTH, 'Mdg-NaCl/binary'],
    ]);
    const fields = proto.decode(data);
    expect(fields.get(1)).toBe(0xf09d8c95);
    expect(fields.get(2)).toBe(300);
    expect(fields.get(4)).toEqual(Buffer.from([0, 1]));
    expect(proto.bytesField(fields, 5).toString()).toBe('Mdg-NaCl/binary');
  });

  it('parses merged dominion packets and drops a truncated tail', () => {
    const data = Buffer.concat([
      packet(Code.HEATING_TEMPERATURE_ROOM, int16(2150)),
      packet(Code.SYSTEM_HEATING_INFO, Buffer.from([1])),
      packet(Code.SYSTEM_ROOM_NAME, Buffer.concat([Buffer.from('\x07Kitchen'), Buffer.alloc(25)])),
      Buffer.from([6, 0]),
    ]);
    const packets = [...dominion.iterPackets(data)];
    expect(packets.map(([, code]) => code)).toEqual([
      Code.HEATING_TEMPERATURE_ROOM,
      Code.SYSTEM_HEATING_INFO,
      Code.SYSTEM_ROOM_NAME,
    ]);
    expect(dominion.decodeValue('decimal', packets[0][2])).toBe(21.5);
    expect(dominion.decodeValue('string', packets[2][2])).toBe('Kitchen');
    expect(dominion.decodeValue('decimal', int16(-0x8000))).toBeNull();
  });

  it('builds the same requests as devireg-ha', () => {
    expect(dominion.readRequest(Code.HEATING_TEMPERATURE_FLOOR)).toEqual(Buffer.from([1, 6, 0x72, 0x72, 0]));
    expect(dominion.writeDecimal(Code.SCHEDULER_SETPOINT_MANUAL, 21.5)).toEqual(
      Buffer.concat([Buffer.from([0, 7, 0x94, 0x72, 2]), int16(2150)]),
    );
  });

  it('writes only the settings the app changes, at their exact sizes', () => {
    expect(dominion.writeDecimal(Code.SCHEDULER_SETPOINT_MANUAL, 21.5).toString('hex')).toBe('00079472026608');
    expect(dominion.writeControlMode(ControlMode.OFF_STATE_ON).toString('hex')).toBe('000791720102');
    expect(dominion.writeAwayCleared().length).toBe(1 + 4 + 14);
    // Installer settings and other codes are never written
    expect(() => dominion.write(Code.SCHEDULER_SETPOINT_MAX_FLOOR, Buffer.alloc(2))).toThrow(/Refusing/);
    expect(() => dominion.write(Code.SCHEDULER_SETPOINT_MANUAL, Buffer.alloc(3))).toThrow(/3 bytes instead of 2/);
    for (const bad of [Number.NaN, Infinity, 4.5, 35.5]) {
      expect(() => dominion.writeDecimal(Code.SCHEDULER_SETPOINT_MANUAL, bad)).toThrow(/Refusing/);
    }
    expect(() => dominion.writeControlMode(9 as ControlMode)).toThrow(/unknown control mode/);
  });

  it('decodes the installer setup', () => {
    const wizard = dominion.decodeValue('wizard', Buffer.from([5, 1, 1, 0, 2, 40]));
    expect(wizard).toEqual({ sensorType: 1, regulationType: 1, flooringType: 0, roomType: 2, outputPower: 1000 });
    expect((dominion.decodeValue('wizard', Buffer.from([5, 1, 1, 0, 2, 255])) as dominion.WizardInfo).outputPower).toBeNull();
  });
});

describe('parseDeviConfig', () => {
  const key = 'AB'.repeat(32);
  it('reads ha-devi-mqtt and app field names', () => {
    const result = parseDeviConfig(
      JSON.stringify({
        privateKey: key,
        houseName: 'Flat',
        rooms: [{ devicePeerID: 'CD'.repeat(32), name: 'Bath' }, { peerId: 'ef'.repeat(32), roomName: 'Hall' }],
      }),
    );
    expect(result).toEqual({
      privateKey: 'ab'.repeat(32),
      houseName: 'Flat',
      rooms: [
        { peerId: 'cd'.repeat(32), name: 'Bath' },
        { peerId: 'ef'.repeat(32), name: 'Hall' },
      ],
    });
  });

  it.each([
    ['nope', 'not valid JSON'],
    ['[]', 'not a JSON object'],
    ['{"privateKey":"12"}', 'privateKey'],
    [JSON.stringify({ privateKey: key, rooms: [{ name: 'x' }] }), 'devicePeerID'],
    [JSON.stringify({ privateKey: key, rooms: [] }), 'no rooms'],
    [JSON.stringify({ privateKey: key, rooms: Array(33).fill({ peerId: 'cd'.repeat(32) }) }), 'more than 32 rooms'],
  ])('rejects %s', (text, message) => {
    expect(() => parseDeviConfig(text)).toThrow(message);
  });
});

describe('limits', () => {
  it('cuts long names in an imported file', () => {
    const result = parseDeviConfig(
      JSON.stringify({ privateKey: 'ab'.repeat(32), houseName: 'h'.repeat(300), rooms: [{ peerId: 'cd'.repeat(32), name: 'n'.repeat(300) }] }),
    );
    expect(result.houseName).toHaveLength(64);
    expect(result.rooms[0].name).toHaveLength(64);
  });

  it('reports a tunnel that fails to send as not connected', () => {
    const house = new DeviRegHouse('ab'.repeat(32), [{ peerId: 'cd'.repeat(32), name: 'Bath' }]);
    const t = house.thermostats.get('cd'.repeat(32))!;
    t.handle(packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.MANUAL])));
    t['tunnel'] = { send: () => { throw new Error('Tunnel is closed'); } } as never;
    t.connected = true;
    expect(() => t.setMode('off')).toThrow(DeviRegError);
    expect(() => t.setTargetTemperature(21)).toThrow(DeviRegError);
  });
});

describe('against a fake grid', () => {
  let grid: FakeGrid;

  afterEach(async () => {
    await grid?.stop();
  });

  it('runs a house end to end', async () => {
    const initial = Buffer.concat([
      packet(Code.HEATING_TEMPERATURE_ROOM, int16(2150)),
      packet(Code.HEATING_TEMPERATURE_FLOOR, int16(2300)),
      packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])),
      packet(Code.SCHEDULER_SETPOINT_COMFORT, int16(2200)),
      packet(Code.SYSTEM_HEATING_INFO, Buffer.from([1])),
      packet(Code.SYSTEM_WIZARD_INFO, Buffer.from([5, 1, 0, 0, 0, 40])),
      packet(Code.SYSTEM_RUNTIME_INFO_RELAY_ON_TIME, uint32(36_000)),
      packet(Code.GLOBAL_SERIALNUMBER, uint32(123456)),
      packet(Code.GLOBAL_SOFTWAREREVISION, Buffer.from([127, 1])),
      // Real thermostats also report codes we only write (seen on hardware)
      packet(Code.SCHEDULER_AWAY, Buffer.alloc(14)),
      packet(0x1234, Buffer.from([0])),
    ]);
    const thermostat = new FakeThermostat(initial);
    grid = new FakeGrid(thermostat);
    const servers = await grid.start();

    const house = new DeviRegHouse(generatePrivateKey().toString('hex'), [{ peerId: thermostat.peerId, name: 'Bathroom' }], {
      servers,
    });
    const t = house.thermostats.get(thermostat.peerId)!;
    const updated = new Promise<void>((resolve) => t.on('update', () => t.values.size && resolve()));
    try {
      house.start();
      await updated;

      expect(t.connected).toBe(true);
      expect(t.roomTemperature).toBe(21.5);
      expect(t.floorTemperature).toBe(23);
      expect(t.regulatedTemperature).toBe(21.5);
      expect(t.mode).toBe('schedule');
      expect(t.targetTemperature).toBe(22);
      expect(t.heaterPower).toBe(1000);
      expect(t.currentPower).toBe(1000);
      expect(t.energyKwh()).toBe(10);
      expect(t.serialNumber).toBe('123456');
      expect(t.firmware).toBe('1.127');
      expect(proto.bytesField(grid.calls[0], 3).toString()).toBe('dominion-1.0');
      expect(grid.pings).toBeGreaterThanOrEqual(1);

      t.setTargetTemperature(24);
      await thermostat.waitForMessages(1);
      expect(thermostat.received[0]).toEqual(
        Buffer.concat([
          dominion.writeDecimal(Code.SCHEDULER_SETPOINT_TEMPORARY, 24),
          dominion.writeControlMode(ControlMode.TEMPORARY_HOME_ON),
        ]),
      );
      // Shown straight away, before the thermostat confirms
      expect(t.mode).toBe('override');
      expect(t.targetTemperature).toBe(24);

      t.setMode('off');
      await thermostat.waitForMessages(2);
      expect(thermostat.received[1]).toEqual(
        Buffer.concat([
          dominion.writeControlMode(ControlMode.TEMPORARY_HOME_OFF),
          dominion.writeControlMode(ControlMode.OFF_STATE_ON),
        ]),
      );
      expect(t.currentPower).toBe(0);

      // While off, a temperature goes to the manual setpoint
      t.setTargetTemperature(19);
      await thermostat.waitForMessages(3);
      expect(thermostat.received[2]).toEqual(dominion.writeDecimal(Code.SCHEDULER_SETPOINT_MANUAL, 19));

      // Pushed updates arrive
      const pushed = new Promise<void>((resolve) => t.on('update', () => t.roomTemperature === 20 && resolve()));
      thermostat.push(packet(Code.HEATING_TEMPERATURE_ROOM, int16(2000)));
      await pushed;
    } finally {
      await house.stop();
    }
    expect(t.connected).toBe(false);
  });

  it('reconnects after the connection drops', async () => {
    const thermostat = new FakeThermostat(packet(Code.HEATING_TEMPERATURE_ROOM, int16(2150)));
    grid = new FakeGrid(thermostat);
    const servers = await grid.start();
    const house = new DeviRegHouse(generatePrivateKey().toString('hex'), [{ peerId: thermostat.peerId, name: 'Bath' }], {
      servers,
    });
    const t = house.thermostats.get(thermostat.peerId)!;
    try {
      house.start();
      await vi.waitFor(() => expect(t.connected).toBe(true), { timeout: 5_000 });
      grid.dropAll();
      await vi.waitFor(() => expect(t.connected).toBe(false), { timeout: 5_000 });
      t.reconnectSoon();
      await vi.waitFor(() => expect(t.connected).toBe(true), { timeout: 10_000 });
      expect(grid.calls.length).toBe(2);
    } finally {
      await house.stop();
    }
  });

  it('replaces a grid connection that stops answering pings', async () => {
    timing.pingInterval = 50;
    timing.pongTimeout = 200;
    const thermostat = new FakeThermostat(packet(Code.HEATING_TEMPERATURE_ROOM, int16(2150)));
    grid = new FakeGrid(thermostat);
    const servers = await grid.start();
    const house = new DeviRegHouse(generatePrivateKey().toString('hex'), [{ peerId: thermostat.peerId, name: 'Bath' }], {
      servers,
    });
    try {
      house.start();
      const t = house.thermostats.get(thermostat.peerId)!;
      await vi.waitFor(() => expect(t.connected).toBe(true), { timeout: 5_000 });
      const first = await house.getGrid();
      grid.answerPings = false;
      await vi.waitFor(() => expect(first.connected).toBe(false), { timeout: 5_000 });
      grid.answerPings = true;
      const second = await house.getGrid();
      expect(second).not.toBe(first);
      expect(second.connected).toBe(true);
    } finally {
      await house.stop();
    }
  });

  it('drops a tunnel that receives a replayed message', async () => {
    const thermostat = new FakeThermostat(packet(Code.HEATING_TEMPERATURE_ROOM, int16(2150)));
    grid = new FakeGrid(thermostat);
    const servers = await grid.start();
    const house = new DeviRegHouse(generatePrivateKey().toString('hex'), [{ peerId: thermostat.peerId, name: 'Bath' }], {
      servers,
    });
    const t = house.thermostats.get(thermostat.peerId)!;
    try {
      house.start();
      await vi.waitFor(() => expect(t.roomTemperature).toBe(21.5), { timeout: 5_000 });
      thermostat.push(packet(Code.HEATING_TEMPERATURE_ROOM, int16(2300)));
      await vi.waitFor(() => expect(t.roomTemperature).toBe(23), { timeout: 5_000 });
      thermostat.tunnels[0].replayLast();
      await vi.waitFor(() => expect(t.lastError).toContain('Replayed message'), { timeout: 5_000 });
      expect(t.roomTemperature).toBe(23);
    } finally {
      await house.stop();
    }
  });

  it('leaves no offline timer running after stop', async () => {
    const thermostat = new FakeThermostat(packet(Code.HEATING_TEMPERATURE_ROOM, int16(2150)));
    grid = new FakeGrid(thermostat);
    const servers = await grid.start();
    const house = new DeviRegHouse(generatePrivateKey().toString('hex'), [{ peerId: thermostat.peerId, name: 'Bath' }], {
      servers,
    });
    const t = house.thermostats.get(thermostat.peerId)!;
    house.start();
    await vi.waitFor(() => expect(t.connected).toBe(true), { timeout: 5_000 });
    await house.stop();
    expect(t['offlineTimer']).toBeNull();
  });

  it('refuses a relay that hands over a different peer', async () => {
    const thermostat = new FakeThermostat(Buffer.alloc(0));
    grid = new FakeGrid(thermostat);
    const servers = await grid.start();
    const client = new Grid(generatePrivateKey(), { servers });
    try {
      await client.connect();
      await expect(client.connectToPeer(Buffer.alloc(32), 'dominion-1.0')).rejects.toThrow(ProtocolError);
      (await client.connectToPeer(Buffer.from(thermostat.peerId, 'hex'), 'dominion-1.0')).close();
      // The phone's configuration tunnel is opened without the check
      (await client.connectToPeer(Buffer.alloc(32), 'dominion-1.0', 15_000, false)).close();
    } finally {
      client.close();
    }
  });

  const HOUSE = { houseName: 'Flat', rooms: [{ peerId: 'AB'.repeat(32), roomName: 'Bath' }] };

  function fakePairing(phone: FakePhone): void {
    vi.spyOn(Grid.prototype, 'pairRemote').mockResolvedValue(Buffer.from(phone.peerId, 'hex'));
    timing.configRetryDelays = [0, 0, 0, 0];
    timing.callbackTimeout = 300;
  }

  it('retries when the app hangs up, keeping the key', async () => {
    const phone = new FakePhone(HOUSE, 2);
    grid = new FakeGrid(phone);
    const servers = await grid.start();
    fakePairing(phone);
    const key = generatePrivateKey();
    const result = await pair('123-456-789', 'Homebridge', { servers, privateKey: key });
    expect(result).toEqual({ privateKey: key.toString('hex'), houseName: 'Flat', rooms: [{ peerId: 'ab'.repeat(32), name: 'Bath' }] });
    expect(phone.received.length).toBe(3);
    const request = JSON.parse(phone.received[0].toString());
    expect(request.phoneName).toBe('Homebridge');
    expect(request.chunkedMessage).toBe(true);
  });

  it('keeps only well-formed rooms from the house the app sends', async () => {
    const phone = new FakePhone({
      houseName: { not: 'a string' },
      rooms: [
        { peerId: 'not hex', roomName: 'Bad' },
        null,
        { peerId: 'CD'.repeat(32), roomName: { evil: true } },
        { peerId: 'AB'.repeat(32), roomName: 'x'.repeat(500) },
      ],
    });
    grid = new FakeGrid(phone);
    const servers = await grid.start();
    fakePairing(phone);
    const result = await pair('123-456-789', 'Homebridge', { servers });
    expect(result.houseName).toBe('DEVIreg');
    expect(result.rooms).toEqual([
      { peerId: 'cd'.repeat(32), name: '' },
      { peerId: 'ab'.repeat(32), name: 'x'.repeat(64) },
    ]);
  });

  it('retries when the relay refuses', async () => {
    const phone = new FakePhone(HOUSE);
    grid = new FakeGrid(phone);
    grid.refuseCalls = 3;
    const servers = await grid.start();
    fakePairing(phone);
    const result = await pair('123-456-789', 'Homebridge', { servers });
    expect(result.houseName).toBe('Flat');
    expect(grid.calls.length).toBe(4);
  });

  it('gives up when the relay always refuses', async () => {
    const phone = new FakePhone(HOUSE);
    grid = new FakeGrid(phone);
    grid.refuseCalls = 100;
    const servers = await grid.start();
    fakePairing(phone);
    await expect(pair('123-456-789', 'Homebridge', { servers })).rejects.toThrow(/refused/);
    expect(grid.calls.length).toBe(timing.configRetryDelays.length + 1);
  });

  it('refuses an unexpected call from the app and reports it', async () => {
    const phone = new FakePhone();
    grid = new FakeGrid(phone);
    grid.callBackProtocol = 'something-else-1.0';
    const servers = await grid.start();
    fakePairing(phone);
    const log = recordingLog();
    await expect(pair('123-456-789', 'Homebridge', { servers, log })).rejects.toThrow(AppClosedConnection);
    expect(grid.callReplies.length).toBeGreaterThan(0);
    expect(grid.callReplies.every((reply) => reply.get(2) === 0)).toBe(true);
    const summary = log.lines.filter((l) => l.includes('Fetching the house failed'));
    expect(summary.length).toBe(1);
    expect(summary[0]).toContain('Peer closed the connection');
    expect(summary[0]).toContain(`${phone.peerId.slice(0, 8)}… (something-else-1.0)`);
  });

  it('receives the house when the iOS app calls back', async () => {
    const phone = new FakeIosPhone(HOUSE);
    grid = new FakeGrid(phone);
    const servers = await grid.start();
    // Pairing itself is simulated; like the real one, it registers the phone
    vi.spyOn(Grid.prototype, 'pairRemote').mockImplementation(async function (this: Grid) {
      this['startAcceptingCalls']();
      this.registerPairings([Buffer.from(phone.peerId, 'hex')]);
      return Buffer.from(phone.peerId, 'hex');
    });
    timing.configRetryDelays = [0, 0, 0, 0];
    const result = await pair('123-456-789', 'Homebridge', { servers });
    expect(result.houseName).toBe('Flat');
    expect(result.rooms).toEqual([{ peerId: 'ab'.repeat(32), name: 'Bath' }]);
    expect(grid.pairings[0].map((p) => p.toString('hex'))).toEqual([phone.peerId]);
    expect(grid.callReplies.map((reply) => [reply.get(1), reply.get(2)])).toEqual([[42, 1]]);
    // The app drops a call whose REDY is empty
    expect(phone.readyPayload).toEqual(Buffer.from([0]));
    expect(JSON.parse(phone.callbackRequests[0].toString())).toMatchObject({ phoneName: 'Homebridge', chunkedMessage: true });
  });

  it('reports a silent app', async () => {
    const phone = new FakePhone(null, 0, true);
    grid = new FakeGrid(phone);
    const servers = await grid.start();
    fakePairing(phone);
    timing.configTimeout = 500;
    const log = recordingLog();
    await expect(pair('123-456-789', 'Homebridge', { servers, log })).rejects.toThrow(/did not answer/);
    expect(phone.received.length).toBe(1);
    expect(log.lines).toContain('Fetching the house failed. Attempts: No answer from the app. Calls from the app: none');
  });

  it('reports the app closing the connection', async () => {
    const phone = new FakePhone();
    grid = new FakeGrid(phone);
    const servers = await grid.start();
    fakePairing(phone);
    await expect(pair('123-456-789', 'Homebridge', { servers })).rejects.toThrow(AppClosedConnection);
    expect(phone.received.length).toBe(timing.configRetryDelays.length + 1);
  });

  it('checks an imported key against the thermostats', async () => {
    const thermostat = new FakeThermostat(Buffer.alloc(0));
    grid = new FakeGrid(thermostat);
    const servers = await grid.start();
    const key = generatePrivateKey().toString('hex');
    const good = { peerId: thermostat.peerId, name: 'Bath' };
    const bad = { peerId: '00'.repeat(32), name: 'Gone' };
    expect(await checkThermostats(key, [good, bad], { servers }, 5_000)).toBe(1);
    await expect(checkThermostats(key, [bad], { servers }, 5_000)).rejects.toThrow(KeyNotAccepted);
  });

  it('skips a grid server that does not answer', async () => {
    const thermostat = new FakeThermostat(Buffer.alloc(0));
    grid = new FakeGrid(thermostat);
    const servers = await grid.start();
    // Accepts TCP but never answers the handshake
    const dead = net.createServer(() => undefined);
    await new Promise<void>((resolve) => dead.listen(0, '127.0.0.1', resolve));
    timing.serverTimeout = 300;
    timing.shuffle = (items) => [...items];
    const client = new Grid(generatePrivateKey(), {
      servers: [['127.0.0.1', (dead.address() as net.AddressInfo).port], ...servers],
    });
    try {
      await client.connect();
      expect(client.connected).toBe(true);
    } finally {
      client.close();
      dead.close();
    }
  });
});

describe('without a grid', () => {
  beforeEach(() => {
    timing.serverTimeout = 300;
  });

  it('reports an unreachable grid as CannotConnect', async () => {
    const dead = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => dead.listen(0, '127.0.0.1', resolve));
    try {
      await expect(
        pair('123-456-789', 'Homebridge', { servers: [['127.0.0.1', (dead.address() as net.AddressInfo).port]] }),
      ).rejects.toThrow(CannotConnect);
    } finally {
      dead.close();
    }
  });

  it('rejects a short OTP', async () => {
    await expect(new Grid(generatePrivateKey()).pairRemote('12')).rejects.toThrow('wrong length');
  });
});
