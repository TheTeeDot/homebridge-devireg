/**
 * Publishing a DEVIreg Smart thermostat over Matter (Homebridge 2.3+ with
 * Matter enabled for this bridge).
 *
 * The thermostat is a heating-only Matter Thermostat. Matter has no room for
 * the app's weekly schedule, so Heat means "on, in the mode set below", and a
 * setpoint change while the schedule runs holds that temperature until the
 * next schedule period, as the DEVIsmart app does. Optional extras are parts
 * of the same accessory: floor and room temperature sensors, a window
 * contact sensor, and vacation and frost protection switches.
 */
import { DeviRegError, showsAsOff } from './api.js';
import { Code } from './dominion.js';
import { MAX_TEMP, MIN_TEMP, PLATFORM_NAME, PLUGIN_NAME, TEMP_STEP } from './settings.js';
// Thermostat.SystemMode
export const SYSTEM_MODE_OFF = 0;
export const SYSTEM_MODE_HEAT = 4;
// Thermostat.ControlSequenceOfOperation
const HEATING_ONLY = 2;
/** Wait for the controller's setpoint to settle before sending it. */
const SETPOINT_DEBOUNCE = 750;
const centi = (celsius) => Math.round(celsius * 100);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const PART_FLOOR = 'floor';
export const PART_ROOM = 'room';
export const PART_WINDOW = 'window';
export const PART_VACATION = 'vacation';
export const PART_FROST = 'frost';
/** The Matter side of one DEVIreg Smart thermostat. */
export class MatterThermostat {
    matter;
    config;
    device;
    log;
    uuid;
    heatMode;
    offMode;
    pending = null;
    lastState = '';
    registered = false;
    info;
    constructor(matter, config, device, log, cached) {
        this.matter = matter;
        this.config = config;
        this.device = device;
        this.log = log;
        this.uuid = MatterThermostat.uuidFor(matter, device.peerId);
        this.heatMode = config.heatMode === 'manual' ? 'manual' : 'schedule';
        this.offMode = config.offMode === 'pause' ? 'pause' : 'off';
        this.info = { serialNumber: cached?.serialNumber, firmware: cached?.firmware };
        device.on('update', () => this.refresh());
    }
    static uuidFor(matter, peerId) {
        return matter.uuid.generate(`devireg-matter:${peerId}`);
    }
    get serialNumber() {
        return this.device.serialNumber ?? this.info.serialNumber ?? this.device.peerId.slice(0, 16);
    }
    /** The accessory to register; also used again on each start. */
    build() {
        const m = this.matter;
        const d = this.device;
        const parts = [];
        const temperatureSensor = (id, name, value) => ({
            id,
            displayName: `${d.name} ${name}`,
            deviceType: m.deviceTypes.TemperatureSensor,
            clusters: {
                temperatureMeasurement: {
                    measuredValue: value === null || value === undefined ? null : centi(value),
                    minMeasuredValue: -5000,
                    maxMeasuredValue: 10000,
                },
            },
        });
        if (this.config.floorSensor ?? true) {
            parts.push(temperatureSensor(PART_FLOOR, 'Floor', d.floorTemperature));
        }
        if (this.config.roomSensor ?? false) {
            parts.push(temperatureSensor(PART_ROOM, 'Room', d.roomTemperature));
        }
        if (this.config.windowSensor ?? false) {
            parts.push({
                id: PART_WINDOW,
                displayName: `${d.name} Window`,
                deviceType: m.deviceTypes.ContactSensor,
                // stateValue true means contact, i.e. the window is closed
                clusters: { booleanState: { stateValue: !this.windowOpen } },
            });
        }
        const modeSwitch = (id, name, mode) => ({
            id,
            displayName: `${d.name} ${name}`,
            deviceType: m.deviceTypes.OnOffOutlet,
            clusters: { onOff: { onOff: d.mode === mode } },
            handlers: {
                onOff: {
                    on: async () => this.setSpecialMode(mode, true),
                    off: async () => this.setSpecialMode(mode, false),
                },
            },
        });
        if (this.config.vacationSwitch ?? false) {
            parts.push(modeSwitch(PART_VACATION, 'Vacation', 'vacation'));
        }
        if (this.config.frostProtectionSwitch ?? false) {
            parts.push(modeSwitch(PART_FROST, 'Frost protection', 'pause'));
        }
        return {
            UUID: this.uuid,
            displayName: d.name,
            deviceType: m.deviceTypes.Thermostat,
            manufacturer: 'Danfoss',
            model: 'DEVIreg Smart',
            serialNumber: this.serialNumber,
            firmwareRevision: this.info.firmware,
            context: { peerId: d.peerId, ...this.info },
            clusters: {
                thermostat: {
                    ...this.thermostatState(),
                    controlSequenceOfOperation: HEATING_ONLY,
                    absMinHeatSetpointLimit: centi(MIN_TEMP),
                    absMaxHeatSetpointLimit: centi(MAX_TEMP),
                    minHeatSetpointLimit: centi(MIN_TEMP),
                    maxHeatSetpointLimit: centi(MAX_TEMP),
                },
            },
            handlers: {
                thermostat: {
                    systemModeChange: async ({ systemMode }) => this.setSystemMode(systemMode),
                    occupiedHeatingSetpointChange: async ({ occupiedHeatingSetpoint }) => this.setSetpoint(occupiedHeatingSetpoint / 100),
                },
            },
            parts: parts.length ? parts : undefined,
        };
    }
    /** Register (or re-register) with the bridge, then push the current state. */
    async register() {
        await this.matter.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [this.build()]);
        this.registered = true;
        this.lastState = '';
        this.refresh();
    }
    get windowOpen() {
        return Boolean(this.device.get(Code.SYSTEM_INFO_WINDOW_OPEN_DETECTION));
    }
    get setpoint() {
        if (this.pending) {
            return this.pending.value;
        }
        const d = this.device;
        const target = showsAsOff(d.mode) ? d.get(Code.SCHEDULER_SETPOINT_MANUAL) : d.targetTemperature;
        return clamp(target ?? 20, MIN_TEMP, MAX_TEMP);
    }
    thermostatState() {
        const d = this.device;
        const temperature = d.regulatedTemperature;
        const off = showsAsOff(d.mode);
        return {
            localTemperature: temperature === null || temperature === undefined ? null : centi(temperature),
            occupiedHeatingSetpoint: centi(this.setpoint),
            systemMode: off ? SYSTEM_MODE_OFF : SYSTEM_MODE_HEAT,
            thermostatRunningState: { heat: !off && Boolean(d.heating) },
        };
    }
    // Controller -> thermostat
    act(action) {
        try {
            action();
        }
        catch (err) {
            this.log.warn(`${this.device.name}: ${err.message}`);
            if (err instanceof DeviRegError) {
                throw new this.matter.status.Busy(err.message);
            }
            throw err;
        }
    }
    setSystemMode(systemMode) {
        const off = showsAsOff(this.device.mode);
        if (systemMode === SYSTEM_MODE_OFF && !off) {
            this.log.info(`${this.device.name}: off (${this.offMode})`);
            this.act(() => this.device.setMode(this.offMode));
        }
        else if (systemMode !== SYSTEM_MODE_OFF && off) {
            this.log.info(`${this.device.name}: on (${this.heatMode})`);
            this.act(() => this.device.setMode(this.heatMode));
        }
    }
    setSetpoint(value) {
        const temperature = clamp(Math.round(value / TEMP_STEP) * TEMP_STEP, MIN_TEMP, MAX_TEMP);
        if (this.pending) {
            clearTimeout(this.pending.timer);
        }
        const timer = setTimeout(() => {
            this.pending = null;
            if (!showsAsOff(this.device.mode) && this.device.targetTemperature === temperature) {
                return;
            }
            try {
                this.log.info(`${this.device.name}: target ${temperature} °C`);
                this.device.setTargetTemperature(temperature);
            }
            catch (err) {
                this.log.warn(`${this.device.name}: could not set the temperature: ${err.message}`);
                this.lastState = '';
                this.refresh();
            }
        }, SETPOINT_DEBOUNCE);
        this.pending = { value: temperature, timer };
    }
    setSpecialMode(mode, on) {
        if (on === (this.device.mode === mode)) {
            return;
        }
        this.log.info(`${this.device.name}: ${mode} ${on ? 'on' : 'off'}`);
        this.act(() => this.device.setMode(on ? mode : 'schedule'));
    }
    // Thermostat -> controller
    refresh() {
        if (!this.registered) {
            return;
        }
        const d = this.device;
        this.updateInfo();
        if (!d.connected || d.mode === undefined) {
            return;
        }
        const thermostat = this.thermostatState();
        const parts = {
            [PART_FLOOR]: ['temperatureMeasurement', { measuredValue: d.floorTemperature == null ? null : centi(d.floorTemperature) }],
            [PART_ROOM]: ['temperatureMeasurement', { measuredValue: d.roomTemperature == null ? null : centi(d.roomTemperature) }],
            [PART_WINDOW]: ['booleanState', { stateValue: !this.windowOpen }],
            [PART_VACATION]: ['onOff', { onOff: d.mode === 'vacation' }],
            [PART_FROST]: ['onOff', { onOff: d.mode === 'pause' }],
        };
        const enabled = {
            [PART_FLOOR]: this.config.floorSensor ?? true,
            [PART_ROOM]: this.config.roomSensor ?? false,
            [PART_WINDOW]: this.config.windowSensor ?? false,
            [PART_VACATION]: this.config.vacationSwitch ?? false,
            [PART_FROST]: this.config.frostProtectionSwitch ?? false,
        };
        // Matter pushes every write to controllers; only send what changed
        const snapshot = JSON.stringify([thermostat, parts]);
        if (snapshot === this.lastState) {
            return;
        }
        const previous = this.lastState ? JSON.parse(this.lastState) : null;
        this.lastState = snapshot;
        const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
        if (!previous || changed(previous[0], thermostat)) {
            void this.matter.updateAccessoryState(this.uuid, 'thermostat', thermostat);
        }
        for (const [id, [cluster, attributes]] of Object.entries(parts)) {
            if (enabled[id] && (!previous || changed(previous[1][id], parts[id]))) {
                void this.matter.updateAccessoryState(this.uuid, cluster, attributes, id);
            }
        }
    }
    updateInfo() {
        const d = this.device;
        const serialNumber = d.serialNumber ?? this.info.serialNumber;
        const firmware = d.firmware ?? this.info.firmware;
        if (serialNumber === this.info.serialNumber && firmware === this.info.firmware) {
            return;
        }
        this.info = { serialNumber, firmware };
        void this.matter.updatePlatformAccessories([
            {
                ...this.build(),
                serialNumber: this.serialNumber,
                firmwareRevision: firmware,
                context: { peerId: d.peerId, ...this.info },
            },
        ]);
    }
}
//# sourceMappingURL=matter.js.map