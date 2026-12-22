/**
 * High-level client for a DEVIreg Smart house.
 *
 * One house shares a single key pair (created when pairing with the app) and
 * contains one or more thermostats, each reached over its own SDG tunnel.
 */

import { EventEmitter } from 'node:events';

import * as dominion from './dominion.js';
import { Code, ControlMode, ControlState, type Value, type WizardInfo } from './dominion.js';
import {
  ConnectionClosed,
  ConnectionRefused,
  Grid,
  type Log,
  PeerSilent,
  PROTOCOL_DOMINION,
  SDGError,
  type Server,
  type Tunnel,
  generatePrivateKey,
  publicKey,
  silentLog,
} from './sdg/index.js';
import { TimeoutError } from './sdg/errors.js';
import { sleep } from './sdg/util.js';

const RECONNECT_DELAY = 10_000;
const MAX_RECONNECT_DELAY = 300_000;
const PING_AFTER = 15_000;
const STALE_AFTER = 30_000;
/**
 * How long a thermostat may be offline before it shows as No Response: the
 * thermostats drop the cloud link now and then and are back within seconds.
 */
export const connectionTiming = { offlineGrace: 120_000 };

/** How often to ask for the heater's total on-time, used for energy. */
const ON_TIME_POLL = 60_000;
const WATCHDOG_INTERVAL = 5_000;

export class DeviRegError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** The SDG grid could not be reached. */
export class CannotConnect extends DeviRegError {}

/** The DEVIsmart app did not send the house after pairing. */
export class AppClosedConnection extends CannotConnect {}

/** The one-time pairing code was rejected or expired. */
export class InvalidOtp extends DeviRegError {}

/** None of the thermostats accepted an imported key. */
export class KeyNotAccepted extends DeviRegError {}

/** Modes as the DEVIsmart app presents them. */
export type Mode = 'schedule' | 'manual' | 'override' | 'vacation' | 'pause' | 'off';

/**
 * Modes Apple Home shows as Off: off, and pause (frost protection), which the
 * DEVIsmart app offers in place of an off button. Pause still heats if the
 * floor nears freezing.
 */
export function showsAsOff(mode: Mode | undefined): boolean {
  return mode === 'off' || mode === 'pause';
}

export const STATE_TO_MODE: ReadonlyMap<ControlState, Mode> = new Map([
  [ControlState.MANUAL, 'manual'],
  [ControlState.AT_HOME, 'schedule'],
  [ControlState.AWAY, 'schedule'],
  [ControlState.VACATION, 'vacation'],
  [ControlState.PAUSE, 'pause'],
  [ControlState.OFF, 'off'],
  [ControlState.AT_HOME_OVERRIDE, 'override'],
]);

/** The state each mode command leads to, used until the thermostat reports. */
const MODE_TO_STATE: Record<Mode, ControlState> = {
  manual: ControlState.MANUAL,
  schedule: ControlState.AT_HOME,
  override: ControlState.AT_HOME_OVERRIDE,
  vacation: ControlState.VACATION,
  pause: ControlState.PAUSE,
  off: ControlState.OFF,
};

/** Which setpoint drives the room temperature in each state. */
export const STATE_SETPOINT: ReadonlyMap<ControlState, Code> = new Map([
  [ControlState.MANUAL, Code.SCHEDULER_SETPOINT_MANUAL],
  [ControlState.AT_HOME, Code.SCHEDULER_SETPOINT_COMFORT],
  [ControlState.AWAY, Code.SCHEDULER_SETPOINT_ECONOMY],
  [ControlState.VACATION, Code.SCHEDULER_SETPOINT_AWAY],
  [ControlState.PAUSE, Code.SCHEDULER_SETPOINT_FROST_PROTECTION],
  [ControlState.AT_HOME_OVERRIDE, Code.SCHEDULER_SETPOINT_TEMPORARY],
]);

/** A thermostat as listed in the shared house configuration. */
export interface Room {
  peerId: string;
  name: string;
  /** Heater power in W, overriding the installer setting (needed for an external relay). */
  heaterPower?: number;
}

/** Everything needed to talk to the house later. */
export interface PairingResult {
  privateKey: string;
  houseName: string;
  rooms: Room[];
}

export interface ClientOptions {
  servers?: Server[];
  log?: Log;
}

const HEX_KEY = /^[0-9a-fA-F]{64}$/;
/** A house has a handful of thermostats; more is a broken or hostile file. */
const MAX_ROOMS = 32;
/** Longest room, house or client name kept. */
export const MAX_NAME = 64;

/** True for a 32-byte key written as 64 hex characters. */
export function isHexKey(value: unknown): value is string {
  return typeof value === 'string' && HEX_KEY.test(value.trim());
}

/** The peer ID (public key) for a private key, as hex. */
export function peerIdFor(privateKey: string): string {
  return publicKey(Buffer.from(privateKey, 'hex')).toString('hex');
}

/**
 * Read a devi_config.json from ha-devi-mqtt or devismart-mqtt (or the same
 * fields by hand). Needs "privateKey" and "rooms", each room with
 * "devicePeerID" (or "peerId") and "name" (or "roomName").
 */
export function parseDeviConfig(text: string): PairingResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new DeviRegError('not valid JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new DeviRegError('not a JSON object');
  }
  const obj = data as Record<string, unknown>;
  const key = String(obj.privateKey ?? '').trim();
  if (!isHexKey(key)) {
    throw new DeviRegError('privateKey must be 64 hex characters');
  }
  const rawRooms = Array.isArray(obj.rooms) ? obj.rooms : [];
  if (rawRooms.length > MAX_ROOMS) {
    throw new DeviRegError(`more than ${MAX_ROOMS} rooms`);
  }
  const rooms = rawRooms.map((room: unknown, index: number): Room => {
    if (!room || typeof room !== 'object') {
      throw new DeviRegError('rooms must be a list of objects');
    }
    const r = room as Record<string, unknown>;
    const peerId = String(r.devicePeerID ?? r.peerId ?? '').trim();
    if (!isHexKey(peerId)) {
      throw new DeviRegError(`room ${index + 1} has no valid devicePeerID`);
    }
    return {
      peerId: peerId.toLowerCase(),
      name: String(r.name ?? r.roomName ?? `Thermostat ${index + 1}`).slice(0, MAX_NAME),
    };
  });
  if (!rooms.length) {
    throw new DeviRegError('no rooms');
  }
  return { privateKey: key.toLowerCase(), houseName: String(obj.houseName ?? 'DEVIreg').slice(0, MAX_NAME), rooms };
}

function logConfigFailure(grid: Grid, log: Log): void {
  const calls = grid.incomingCalls.map(([peer, protocol]) => `${peer.slice(0, 8)}… (${protocol})`).join(', ');
  log.warn(
    `Fetching the house failed. Attempts: ${grid.configErrors.join('; ') || 'none'}. ` +
      `Calls from the app: ${calls || 'none'}`,
  );
}

const isNetworkError = (err: unknown): boolean => err instanceof SDGError || err instanceof Error;

/**
 * Try each thermostat with an imported key; return how many answered.
 *
 * Throws CannotConnect if the grid can't be reached and KeyNotAccepted if no
 * thermostat answers.
 */
export async function checkThermostats(
  privateKey: string,
  rooms: Room[],
  { servers, log = silentLog }: ClientOptions = {},
  timeout = 15_000,
): Promise<number> {
  const grid = new Grid(Buffer.from(privateKey, 'hex'), { servers, log });
  try {
    await grid.connect();
  } catch (err) {
    grid.close();
    throw new CannotConnect((err as Error).message);
  }
  let answered = 0;
  try {
    for (const room of rooms) {
      try {
        const tunnel = await grid.connectToPeer(Buffer.from(room.peerId, 'hex'), PROTOCOL_DOMINION, timeout);
        tunnel.close();
        answered += 1;
      } catch (err) {
        log.warn(`Thermostat ${room.name} did not answer: ${(err as Error).message}`);
      }
    }
  } finally {
    grid.close();
  }
  if (!answered) {
    throw new KeyNotAccepted('None of the thermostats accepted this key');
  }
  return answered;
}

/**
 * Pair with the DEVIsmart app using a 'Share house' one-time code.
 *
 * Pass the same privateKey when retrying with a new code, like the app
 * expects from one client. A new key is made when none is given.
 */
export async function pair(
  otp: string,
  userName: string,
  { servers, log = silentLog, privateKey }: ClientOptions & { privateKey?: Buffer } = {},
): Promise<PairingResult> {
  const key = privateKey ?? generatePrivateKey();
  const grid = new Grid(key, { servers, log });
  try {
    await grid.connect();
  } catch (err) {
    throw new CannotConnect((err as Error).message);
  }
  let config;
  try {
    let phoneId: Buffer;
    try {
      phoneId = await grid.pairRemote(otp);
    } catch (err) {
      // A wrong or expired code shows up as a refusal or a timeout
      throw new InvalidOtp((err as Error).message);
    }
    try {
      config = await grid.fetchHouseConfig(phoneId, userName);
    } catch (err) {
      logConfigFailure(grid, log);
      if (err instanceof ConnectionClosed || err instanceof ConnectionRefused || err instanceof PeerSilent) {
        throw new AppClosedConnection(`The DEVIsmart app did not send the house: ${err.message}`);
      }
      if (err instanceof TimeoutError || isNetworkError(err)) {
        throw new CannotConnect(`Could not receive the house from the app: ${(err as Error).message}`);
      }
      throw err;
    }
  } finally {
    grid.close();
  }

  // The house comes from the phone: keep only well-formed rooms, as strings
  const rooms = (Array.isArray(config?.rooms) ? config.rooms : [])
    .filter((room) => room && isHexKey(room.peerId))
    .slice(0, MAX_ROOMS)
    .map((room): Room => ({
      peerId: String(room.peerId).trim().toLowerCase(),
      name: typeof room.roomName === 'string' ? room.roomName.slice(0, MAX_NAME) : '',
    }));
  if (!rooms.length) {
    throw new DeviRegError('The shared house has no DEVIreg Smart thermostats');
  }
  const houseName = typeof config?.houseName === 'string' && config.houseName ? config.houseName.slice(0, MAX_NAME) : 'DEVIreg';
  return { privateKey: key.toString('hex'), houseName, rooms };
}

/** "45 s", "2 min" or "3 h 5 min", for the log. */
function duration(ms: number): string {
  const seconds = Math.round(ms / 1_000);
  if (seconds < 60) {
    return `${seconds} s`;
  }
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Live state of one thermostat, kept up to date over its tunnel. */
export class Thermostat extends EventEmitter<{ update: [] }> {
  readonly peerId: string;
  readonly name: string;
  readonly values = new Map<Code, Value>();
  private readonly heaterPowerOverride: number | undefined;
  private lastOnTimePoll = 0;
  connected = false;
  /**
   * False once the thermostat has been offline for longer than
   * connectionTiming.offlineGrace; controllers then show it as not responding.
   */
  reachable = true;
  /** ms offline before reachable turns false; set from the plugin config. */
  offlineGrace = connectionTiming.offlineGrace;
  lastError: string | null = null;
  private downSince: number | null = null;
  private offlineTimer: NodeJS.Timeout | null = null;
  messagesReceived = 0;
  private tunnel: Tunnel | null = null;
  private stopping = false;
  private running: Promise<void> | null = null;
  private lastPacket = 0;
  private failures = 0;
  private wakeUp: (() => void) | null = null;

  constructor(
    private readonly house: DeviRegHouse,
    room: Room,
    private readonly log: Log,
  ) {
    super();
    this.peerId = room.peerId;
    this.name = room.name;
    this.heaterPowerOverride = room.heaterPower && room.heaterPower > 0 ? room.heaterPower : undefined;
  }

  // Values

  get<T extends Value = Value>(code: Code): T | undefined {
    return this.values.get(code) as T | undefined;
  }

  get controlState(): ControlState | undefined {
    const value = this.get<number>(Code.SCHEDULER_CONTROL_INFO);
    return value !== undefined && value !== null && value in ControlState ? (value as ControlState) : undefined;
  }

  get mode(): Mode | undefined {
    const state = this.controlState;
    return state === undefined ? undefined : STATE_TO_MODE.get(state);
  }

  get targetTemperature(): number | null | undefined {
    const state = this.controlState;
    const code = state === undefined ? undefined : STATE_SETPOINT.get(state);
    return code === undefined ? undefined : this.get<number | null>(code);
  }

  get wizard(): WizardInfo | undefined {
    return this.get<WizardInfo>(Code.SYSTEM_WIZARD_INFO) ?? undefined;
  }

  /** Heater power in W from the installer setup; null for an external relay. */
  get heaterPower(): number | null | undefined {
    return this.heaterPowerOverride ?? this.wizard?.outputPower;
  }

  get floorTemperature(): number | null | undefined {
    return this.get<number | null>(Code.HEATING_TEMPERATURE_FLOOR);
  }

  get roomTemperature(): number | null | undefined {
    return this.get<number | null>(Code.HEATING_TEMPERATURE_ROOM);
  }

  /** True when the installer set it up to regulate on the floor sensor. */
  get regulatesOnFloor(): boolean {
    return this.wizard?.regulationType === dominion.REGULATION_FLOOR;
  }

  /** The reading the thermostat regulates on, as shown on its display. */
  get regulatedTemperature(): number | null | undefined {
    const room = this.roomTemperature;
    const floor = this.floorTemperature;
    if (this.regulatesOnFloor && floor !== null && floor !== undefined) {
      return floor;
    }
    return room ?? floor;
  }

  get heating(): boolean | undefined {
    return this.get<boolean>(Code.SYSTEM_HEATING_INFO);
  }

  /** Power draw estimated from the heater rating: full power while heating. */
  get currentPower(): number | undefined {
    const power = this.heaterPower;
    const heating = this.heating;
    if (!power || heating === undefined) {
      return undefined;
    }
    return heating && this.mode !== 'off' ? power : 0;
  }

  /**
   * Lifetime energy in mWh, estimated like the DEVIsmart app: the heater's
   * total on-time times its rated power. The thermostat has no meter.
   */
  get energyMilliwattHours(): number | undefined {
    const seconds = this.get<number>(Code.SYSTEM_RUNTIME_INFO_RELAY_ON_TIME);
    const power = this.heaterPower;
    if (seconds === undefined || seconds === null || !power) {
      return undefined;
    }
    return Math.round((seconds * power * 1_000) / 3_600);
  }

  /** Energy estimated like the app does: heater on-time times heater power. */
  energyKwh(onTimeCode: Code = Code.SYSTEM_RUNTIME_INFO_RELAY_ON_TIME): number | undefined {
    const seconds = this.get<number>(onTimeCode);
    const power = this.heaterPower;
    if (seconds === undefined || seconds === null || !power) {
      return undefined;
    }
    return Math.round((seconds * power) / 3_600) / 1_000;
  }

  get alarms(): number {
    return this.get<number>(Code.SYSTEM_ALARM_INFO) ?? 0;
  }

  get serialNumber(): string | undefined {
    const serial = this.get<number>(Code.GLOBAL_SERIALNUMBER);
    return serial ? String(serial) : undefined;
  }

  get firmware(): string | undefined {
    const version = this.get<string>(Code.GLOBAL_SOFTWAREREVISION);
    const build = this.get<number>(Code.GLOBAL_SOFTWAREBUILDREVISION);
    if (!version) {
      return undefined;
    }
    return build !== undefined && build !== null ? `${version}.${build & 0xffff}` : version;
  }

  get hardware(): string | undefined {
    return this.get<string>(Code.GLOBAL_HARDWAREREVISION) ?? undefined;
  }

  // Connection

  start(): void {
    this.stopping = false;
    if (!this.connected) {
      this.wentDown();
    }
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.offlineTimer) {
      clearTimeout(this.offlineTimer);
      this.offlineTimer = null;
    }
    this.wakeUp?.();
    this.closeTunnel();
    await this.running;
  }

  private notify(): void {
    try {
      this.emit('update');
    } catch (err) {
      // A listener bug must never take down the thermostat connection
      this.log.error(`Error in DEVIreg update listener: ${(err as Error).stack ?? err}`);
    }
  }

  private closeTunnel(): void {
    if (this.tunnel) {
      this.tunnel.close();
      this.tunnel = null;
    }
    if (this.connected) {
      this.connected = false;
      this.wentDown();
      this.notify();
    }
  }

  /** Start the clock that marks the thermostat unreachable if it stays down. */
  private wentDown(): void {
    if (this.stopping) {
      return; // Shutting down: no timer may outlive the plugin
    }
    this.downSince ??= Date.now();
    this.offlineTimer ??= setTimeout(() => {
      this.offlineTimer = null;
      if (this.connected || this.stopping) {
        return;
      }
      this.reachable = false;
      this.log.warn(
        `Thermostat ${this.name} has been offline for ${duration(Date.now() - this.downSince!)} (${this.lastError ?? 'no connection'}). ` +
          'It shows as not responding until it reconnects; retrying in the background.',
      );
      this.notify();
    }, this.offlineGrace);
  }

  /** Called once a session is up. */
  private cameBack(): void {
    if (this.offlineTimer) {
      clearTimeout(this.offlineTimer);
      this.offlineTimer = null;
    }
    const since = this.downSince;
    this.downSince = null;
    if (!this.reachable) {
      this.reachable = true;
      this.log.info(`Thermostat ${this.name} is back online after ${duration(Date.now() - (since ?? Date.now()))}`);
    }
  }

  private async run(): Promise<void> {
    while (!this.stopping) {
      try {
        await this.session();
      } catch (err) {
        if (this.stopping) {
          break;
        }
        this.failures += 1;
        this.lastError = `${(err as Error).name}: ${(err as Error).message}`;
        // One line is logged if it stays down (see wentDown); retries stay in the debug log
        this.log.debug(`Thermostat ${this.name}: connection attempt failed: ${this.lastError}`);
      }
      this.closeTunnel();
      if (this.stopping) {
        break;
      }
      const delay = Math.min(RECONNECT_DELAY * 2 ** Math.max(0, this.failures - 1), MAX_RECONNECT_DELAY);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);
        this.wakeUp = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wakeUp = null;
    }
  }

  private async session(): Promise<void> {
    const grid = await this.house.getGrid();
    const tunnel = await grid.connectToPeer(Buffer.from(this.peerId, 'hex'), PROTOCOL_DOMINION);
    if (this.stopping) {
      tunnel.close();
      return;
    }
    this.tunnel = tunnel;
    this.lastPacket = Date.now();
    this.connected = true;
    this.cameBack();
    this.lastOnTimePoll = Date.now();
    this.lastError = null;
    this.failures = 0;
    if (this.messagesReceived === 0) {
      this.log.info(`Connected to thermostat ${this.name}`);
    } else {
      this.log.debug(`Reconnected to thermostat ${this.name}`);
    }
    this.notify();
    let first = true;
    const watchdog = setInterval(() => this.watchdog(tunnel), WATCHDOG_INTERVAL);
    try {
      for (;;) {
        let data = await tunnel.recv();
        if (first) {
          // The first message carries one garbage byte, a known quirk
          data = data.subarray(1);
          first = false;
        }
        this.handle(data);
      }
    } finally {
      clearInterval(watchdog);
    }
  }

  private watchdog(tunnel: Tunnel): void {
    const idle = Date.now() - this.lastPacket;
    if (idle > STALE_AFTER) {
      // Closing the tunnel ends the receive loop, which reconnects
      this.lastError = `silent for ${Math.round(idle / 1000)} s`;
      this.log.debug(`Thermostat ${this.name} silent for ${Math.round(idle / 1000)}s, reconnecting`);
      tunnel.close();
    } else if (Date.now() - this.lastOnTimePoll >= ON_TIME_POLL) {
      // The on-time is only sent on connect, so ask for it now and then; this
      // also keeps the tunnel busy
      this.lastOnTimePoll = Date.now();
      this.request(tunnel, Code.SYSTEM_RUNTIME_INFO_RELAY_ON_TIME);
    } else if (idle > PING_AFTER) {
      this.request(tunnel, Code.HEATING_TEMPERATURE_FLOOR);
    }
  }

  private request(tunnel: Tunnel, code: Code): void {
    try {
      tunnel.send(dominion.readRequest(code));
    } catch {
      // The receive loop notices a dead tunnel
    }
  }

  /** Apply data the thermostat sent; exposed for tests. */
  handle(data: Buffer): void {
    this.lastPacket = Date.now();
    this.messagesReceived += 1;
    this.log.debug(`Thermostat ${this.name} sent ${data.toString('hex')}`);
    let changed = false;
    for (const [, code, payload] of dominion.iterPackets(data)) {
      const info = dominion.CODE_INFO.get(code as Code);
      if (!info) {
        continue; // Unknown, or a code we only ever write, such as SCHEDULER_AWAY
      }
      let value: Value;
      try {
        value = dominion.decodeValue(info[1], payload);
      } catch {
        this.log.debug(`Bad payload for ${Code[code]}: ${payload.toString('hex')}`);
        continue;
      }
      if (!sameValue(this.values.get(code as Code), value)) {
        this.values.set(code as Code, value);
        changed = true;
      }
    }
    if (changed) {
      this.notify();
    }
  }

  // Commands

  private send(data: Buffer): void {
    if (!this.tunnel || !this.connected) {
      throw new DeviRegError(`${this.name} is not connected`);
    }
    try {
      this.tunnel.send(data);
    } catch (err) {
      // A tunnel that just dropped: report it like "not connected", so
      // HomeKit and Matter answer with a communication error
      throw new DeviRegError(`${this.name} is not connected: ${(err as Error).message}`);
    }
  }

  /** Record what we just told the thermostat, until it reports back. */
  private assume(code: Code, value: Value): void {
    if (!sameValue(this.values.get(code), value)) {
      this.values.set(code, value);
      this.notify();
    }
  }

  /**
   * Change the setpoint used by the current mode.
   *
   * While off or paused, this sets the manual setpoint, used once the
   * thermostat is switched to manual (HomeKit scenes may set the temperature
   * before the mode); the frost protection setpoint is left alone.
   */
  setTargetTemperature(temperature: number): void {
    const state = this.controlState;
    if (state === ControlState.AT_HOME || state === ControlState.AWAY) {
      // Changing a schedule setpoint would alter every scheduled day, so do
      // what the app does: hold this temperature until the next period.
      this.send(
        Buffer.concat([
          dominion.writeDecimal(Code.SCHEDULER_SETPOINT_TEMPORARY, temperature),
          dominion.writeControlMode(ControlMode.TEMPORARY_HOME_ON),
        ]),
      );
      this.values.set(Code.SCHEDULER_SETPOINT_TEMPORARY, temperature);
      this.assume(Code.SCHEDULER_CONTROL_INFO, ControlState.AT_HOME_OVERRIDE);
      return;
    }
    const code =
      (state !== undefined && state !== ControlState.PAUSE && STATE_SETPOINT.get(state)) ||
      Code.SCHEDULER_SETPOINT_MANUAL;
    this.send(dominion.writeDecimal(code, temperature));
    this.assume(code, temperature);
  }

  /** Switch control mode, cancelling 'special' modes first like the app does. */
  setMode(mode: Mode): void {
    const state = this.controlState;
    if (state === undefined || state === ControlState.CONFIGURING || state === ControlState.FATAL) {
      throw new DeviRegError(`${this.name} cannot change mode right now`);
    }
    if (STATE_TO_MODE.get(state) === mode) {
      return;
    }

    const out: Buffer[] = [];
    if (state === ControlState.VACATION) {
      out.push(dominion.writeAwayCleared(), dominion.writeBool(Code.SCHEDULER_AWAY_ISPLANNED, false));
    } else if (state === ControlState.PAUSE) {
      out.push(dominion.writeControlMode(ControlMode.FROST_PROTECTION_OFF));
    } else if (state === ControlState.OFF) {
      out.push(dominion.writeControlMode(ControlMode.OFF_STATE_OFF));
    } else if (state === ControlState.AT_HOME_OVERRIDE) {
      out.push(dominion.writeControlMode(ControlMode.TEMPORARY_HOME_OFF));
    }

    switch (mode) {
      case 'manual':
        out.push(dominion.writeControlMode(ControlMode.WEEKLY_SCHEDULE_OFF));
        break;
      case 'schedule':
        out.push(dominion.writeControlMode(ControlMode.WEEKLY_SCHEDULE_ON));
        break;
      case 'override':
        out.push(dominion.writeControlMode(ControlMode.TEMPORARY_HOME_ON));
        break;
      case 'vacation':
        out.push(dominion.writeAwayCleared(), dominion.writeBool(Code.SCHEDULER_AWAY_ISPLANNED, true));
        break;
      case 'pause':
        out.push(dominion.writeControlMode(ControlMode.FROST_PROTECTION_ON));
        break;
      case 'off':
        out.push(dominion.writeControlMode(ControlMode.OFF_STATE_ON));
        break;
      default:
        throw new DeviRegError(`Unknown mode ${String(mode)}`);
    }
    this.send(Buffer.concat(out));
    this.assume(Code.SCHEDULER_CONTROL_INFO, MODE_TO_STATE[mode]);
  }

  /** Wake a reconnect that is waiting, e.g. after the grid came back. */
  reconnectSoon(): void {
    this.wakeUp?.();
  }
}

function sameValue(a: Value | undefined, b: Value): boolean {
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return a === b;
}

/** A shared house: one grid connection plus a tunnel per thermostat. */
export class DeviRegHouse {
  private readonly privateKey: Buffer;
  private readonly servers?: Server[];
  private readonly log: Log;
  private grid: Grid | null = null;
  private gridPending: Promise<Grid> | null = null;
  readonly thermostats: Map<string, Thermostat>;

  constructor(privateKey: string, rooms: Room[], { servers, log = silentLog }: ClientOptions = {}) {
    this.privateKey = Buffer.from(privateKey, 'hex');
    this.servers = servers;
    this.log = log;
    this.thermostats = new Map(rooms.map((room) => [room.peerId, new Thermostat(this, room, log)]));
  }

  /**
   * Start every thermostat connection. Each keeps retrying in the background,
   * so a grid outage at startup only delays them.
   */
  start(): void {
    for (const thermostat of this.thermostats.values()) {
      thermostat.start();
    }
  }

  async stop(): Promise<void> {
    await Promise.all([...this.thermostats.values()].map((t) => t.stop()));
    this.grid?.close();
    this.grid = null;
  }

  /** The shared grid connection, reconnected when needed. */
  async getGrid(): Promise<Grid> {
    if (this.grid?.connected) {
      return this.grid;
    }
    this.gridPending ??= (async () => {
      try {
        const grid = new Grid(this.privateKey, {
          servers: this.servers,
          log: this.log,
          // Thermostats waiting to retry get a new grid right away
          onDisconnect: () => this.thermostats.forEach((t) => t.reconnectSoon()),
        });
        await grid.connect();
        this.grid = grid;
        return grid;
      } finally {
        this.gridPending = null;
      }
    })();
    return this.gridPending;
  }

  get gridConnected(): boolean {
    return this.grid?.connected ?? false;
  }
}

export { generatePrivateKey, publicKey, sleep };
