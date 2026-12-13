/**
 * Publishing a DEVIreg Smart thermostat over Matter (Homebridge 2.3+ with
 * Matter enabled for this bridge).
 *
 * The thermostat is a heating-only Matter Thermostat. Matter has no room for
 * the app's weekly schedule, so Heat means "on, in the mode set below", and a
 * setpoint change while the schedule runs holds that temperature until the
 * next schedule period, as the DEVIsmart app does. Optional extras (floor and
 * room temperature sensors, a window contact sensor, vacation and frost
 * protection switches) are accessories of their own, or parts of the
 * thermostat with groupExtras.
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
/** Energy readings go to every controller at once, so send them at most this often. */
const ENERGY_INTERVAL = 60_000;
// MeasurementTypeEnum
const MEASUREMENT_ACTIVE_POWER = 5;
const MEASUREMENT_ELECTRICAL_ENERGY = 14;
/** The installer sets heater power in 25 W steps. */
const POWER_ACCURACY_MW = 25_000;
/**
 * Power and energy are estimates (heater rating times on-time, as in the
 * DEVIsmart app), so they are declared as not measured.
 */
const POWER_ACCURACY = [
    {
        measurementType: MEASUREMENT_ACTIVE_POWER,
        measured: false,
        minMeasuredValue: 0,
        maxMeasuredValue: 10_000_000,
        accuracyRanges: [{ rangeMin: 0, rangeMax: 10_000_000, fixedMax: POWER_ACCURACY_MW }],
    },
];
const ENERGY_ACCURACY = {
    measurementType: MEASUREMENT_ELECTRICAL_ENERGY,
    measured: false,
    minMeasuredValue: 0,
    maxMeasuredValue: 1_000_000_000_000_000,
    accuracyRanges: [{ rangeMin: 0, rangeMax: 1_000_000_000_000_000, percentMax: 1_000 }],
};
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
    lastEnergy = null;
    /** What controllers were last told about reachability (registering says reachable). */
    shownReachable = true;
    energyTimer = null;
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
    /**
     * True to publish the extras as parts of the thermostat. Apple Home then
     * groups them into one tile, which can't be split and may show a sensor
     * instead of the thermostat, so they are separate accessories by default.
     */
    get grouped() {
        return this.config.groupExtras ?? false;
    }
    /** UUID of an extra published as its own accessory. */
    static extraUuidFor(matter, peerId, partId) {
        return matter.uuid.generate(`devireg-matter:${peerId}:${partId}`);
    }
    /** Every accessory this thermostat registers. */
    get uuids() {
        const extras = this.grouped ? [] : this.extras().map((part) => this.extraUuid(part.id));
        return [this.uuid, ...extras];
    }
    extraUuid(partId) {
        return MatterThermostat.extraUuidFor(this.matter, this.device.peerId, partId);
    }
    /** The accessories to register; also used again on each start. */
    buildAll() {
        if (this.grouped) {
            return [this.build()];
        }
        const extras = this.extras().map((part) => ({
            UUID: this.extraUuid(part.id),
            displayName: part.displayName ?? part.id,
            deviceType: part.deviceType,
            manufacturer: 'Danfoss',
            model: 'DEVIreg Smart',
            serialNumber: `${this.serialNumber}-${part.id}`,
            firmwareRevision: this.info.firmware,
            context: { peerId: this.device.peerId, part: part.id },
            clusters: part.clusters,
            handlers: part.handlers,
        }));
        return [this.build(), ...extras];
    }
    /** The floor sensor, switches and so on that the settings turn on. */
    extras() {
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
        return parts;
    }
    /** The thermostat accessory, with the extras as parts when grouped. */
    build() {
        const m = this.matter;
        const d = this.device;
        const parts = this.grouped ? this.extras() : [];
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
                ...(this.energyEnabled && {
                    electricalPowerMeasurement: { powerMode: 2, activePower: this.activePower, accuracy: POWER_ACCURACY },
                    electricalEnergyMeasurement: { cumulativeEnergyImported: this.energyReading, accuracy: ENERGY_ACCURACY },
                }),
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
    /**
     * Push state to the bridge. Homebridge rejects an update while Matter is
     * not running or the accessory is gone; that must not become an unhandled
     * rejection, which would stop the bridge.
     */
    update(uuid, cluster, attributes, partId) {
        this.safely(`update ${cluster}`, () => partId === undefined
            ? this.matter.updateAccessoryState(uuid, cluster, attributes)
            : this.matter.updateAccessoryState(uuid, cluster, attributes, partId));
    }
    updateAccessories(accessories) {
        this.safely('update the accessory', () => this.matter.updatePlatformAccessories(accessories));
    }
    safely(what, call) {
        const report = (err) => this.log.debug(`${this.device.name}: could not ${what}: ${err.message}`);
        try {
            call()?.catch(report);
        }
        catch (err) {
            report(err);
        }
    }
    /** Register (or re-register) with the bridge, then push the current state. */
    async register() {
        await this.matter.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, this.buildAll());
        this.registered = true;
        this.lastState = '';
        this.shownReachable = true;
        this.refresh();
    }
    get energyEnabled() {
        return this.config.energy ?? true;
    }
    /** Estimated power draw in mW, or null before the thermostat has reported. */
    get activePower() {
        const power = this.device.connected ? this.device.currentPower : undefined;
        return power === undefined ? null : power * 1_000;
    }
    get energyReading() {
        const energy = this.device.energyMilliwattHours;
        return energy === undefined ? null : { energy, endTimestamp: Math.floor(Date.now() / 1_000) };
    }
    /** Send the energy total when it grew, at most once a minute. */
    refreshEnergy() {
        const energy = this.device.energyMilliwattHours;
        if (energy === undefined || (this.lastEnergy && energy <= this.lastEnergy.value)) {
            // The total never goes down; ignore a lower value (say, a heater power change)
            return;
        }
        const wait = this.lastEnergy ? this.lastEnergy.at + ENERGY_INTERVAL - Date.now() : 0;
        if (wait > 0) {
            this.energyTimer ??= setTimeout(() => {
                this.energyTimer = null;
                this.refreshEnergy();
            }, wait).unref();
            return;
        }
        this.lastEnergy = { value: energy, at: Date.now() };
        this.update(this.uuid, 'electricalEnergyMeasurement', {
            cumulativeEnergyImported: { energy, endTimestamp: Math.floor(Date.now() / 1_000) },
        });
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
        if (d.reachable !== this.shownReachable) {
            this.setReachable(d.reachable);
        }
        if (!d.connected || d.mode === undefined) {
            return;
        }
        if (this.energyEnabled) {
            this.refreshEnergy();
        }
        const thermostat = this.thermostatState();
        const power = this.energyEnabled ? this.activePower : null;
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
        const snapshot = JSON.stringify([thermostat, parts, power]);
        if (snapshot === this.lastState) {
            return;
        }
        const previous = this.lastState
            ? JSON.parse(this.lastState)
            : null;
        this.lastState = snapshot;
        const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
        if (!previous || changed(previous[0], thermostat)) {
            this.update(this.uuid, 'thermostat', thermostat);
        }
        if (this.energyEnabled && (!previous || previous[2] !== power)) {
            this.update(this.uuid, 'electricalPowerMeasurement', { activePower: power });
        }
        for (const [id, [cluster, attributes]] of Object.entries(parts)) {
            if (enabled[id] && (!previous || changed(previous[1][id], parts[id]))) {
                if (this.grouped) {
                    this.update(this.uuid, cluster, attributes, id);
                }
                else {
                    this.update(this.extraUuid(id), cluster, attributes);
                }
            }
        }
    }
    /**
     * Tell controllers a thermostat is (un)reachable, on the thermostat and on
     * each extra published on its own. While unreachable the readings are
     * cleared too, so a controller that ignores reachability shows no value
     * rather than a stale one; on return everything is sent again.
     */
    setReachable(reachable) {
        this.shownReachable = reachable;
        const uuids = this.uuids;
        for (const uuid of uuids) {
            this.update(uuid, 'bridgedDeviceBasicInformation', { reachable });
        }
        if (reachable) {
            this.lastState = '';
            return;
        }
        this.update(this.uuid, 'thermostat', {
            localTemperature: null,
            thermostatRunningState: { heat: false },
        });
        if (this.energyEnabled) {
            this.update(this.uuid, 'electricalPowerMeasurement', { activePower: null });
        }
        for (const part of this.extras()) {
            if (part.deviceType !== this.matter.deviceTypes.TemperatureSensor) {
                continue;
            }
            const attributes = { measuredValue: null };
            if (this.grouped) {
                this.update(this.uuid, 'temperatureMeasurement', attributes, part.id);
            }
            else {
                this.update(this.extraUuid(part.id), 'temperatureMeasurement', attributes);
            }
        }
        // Send everything again once it is back
        this.lastState = '';
    }
    updateInfo() {
        const d = this.device;
        const serialNumber = d.serialNumber ?? this.info.serialNumber;
        const firmware = d.firmware ?? this.info.firmware;
        if (serialNumber === this.info.serialNumber && firmware === this.info.firmware) {
            return;
        }
        this.info = { serialNumber, firmware };
        this.updateAccessories([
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