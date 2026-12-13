import type { PlatformConfig } from 'homebridge';

/** The name users put in config.json's "platform" field. */
export const PLATFORM_NAME = 'DeviReg';

/** Must match the name in package.json. */
export const PLUGIN_NAME = 'homebridge-devireg';

export const MIN_TEMP = 5;
export const MAX_TEMP = 35;
export const TEMP_STEP = 0.5;

export interface RoomConfig {
  peerId: string;
  name?: string;
  /** Heater power in W, for energy; overrides the installer setting, and is needed with an external relay. */
  heaterPower?: number;
}

/** How the thermostats are published to Apple Home and other controllers. */
export type PublishAs = 'auto' | 'matter' | 'hap';

export interface DeviRegConfig extends PlatformConfig {
  /**
   * "auto" (default): Matter when this bridge has Matter turned on, otherwise
   * HomeKit (HAP). "matter" or "hap" to choose.
   */
  publishAs?: PublishAs;
  /** Matter only: what Heat switches to from Off (default the weekly schedule). */
  heatMode?: 'schedule' | 'manual';
  /** What Off in Apple Home switches to: off (default) or pause (frost protection). Both show as Off. */
  offMode?: 'off' | 'pause';
  /** 64 hex characters: the key created when pairing with the DEVIsmart app. */
  privateKey?: string;
  houseName?: string;
  rooms?: RoomConfig[];
  /** Add a temperature sensor with the floor reading (default true). */
  floorSensor?: boolean;
  /** Minutes a thermostat may be offline before it shows as not responding (default 2). */
  offlineAfter?: number;
  /** Matter only: publish the extras as parts of the thermostat (one grouped tile in Apple Home) instead of separate accessories. */
  groupExtras?: boolean;
  /** Matter only: report estimated power and energy (default true). */
  energy?: boolean;
  /** Add a temperature sensor with the room (air) reading (default false). */
  roomSensor?: boolean;
  /** Add a contact sensor that opens when the thermostat detects an open window. */
  windowSensor?: boolean;
  /** Add a switch for the app's vacation mode. */
  vacationSwitch?: boolean;
  /** Add a switch for the app's pause (frost protection) mode. */
  frostProtectionSwitch?: boolean;
}
