/**
 * DEVIreg Smart application protocol ("dominion-1.0").
 *
 * Messages are small typed values: 1 byte class, 2 bytes code (LE), 1 byte
 * length, payload. Outgoing messages carry an extra leading byte: 0 to write a
 * value, 1 to request it. Codes come from the openHAB DEVIreg binding, via
 * devireg-ha.
 */
export var MsgClass;
(function (MsgClass) {
    MsgClass[MsgClass["DEVICEGLOBAL"] = 0] = "DEVICEGLOBAL";
    MsgClass[MsgClass["WIFI"] = 2] = "WIFI";
    MsgClass[MsgClass["MDG"] = 3] = "MDG";
    MsgClass[MsgClass["DOMINION_SYSTEM"] = 5] = "DOMINION_SYSTEM";
    MsgClass[MsgClass["DOMINION_HEATING"] = 6] = "DOMINION_HEATING";
    MsgClass[MsgClass["DOMINION_SCHEDULER"] = 7] = "DOMINION_SCHEDULER";
    MsgClass[MsgClass["DOMINION_LOGS"] = 8] = "DOMINION_LOGS";
})(MsgClass || (MsgClass = {}));
export var Code;
(function (Code) {
    Code[Code["GLOBAL_SOFTWAREBUILDREVISION"] = 8] = "GLOBAL_SOFTWAREBUILDREVISION";
    Code[Code["GLOBAL_SERIALNUMBER"] = 22] = "GLOBAL_SERIALNUMBER";
    Code[Code["GLOBAL_HARDWAREREVISION"] = 34] = "GLOBAL_HARDWAREREVISION";
    Code[Code["GLOBAL_SOFTWAREREVISION"] = 35] = "GLOBAL_SOFTWAREREVISION";
    Code[Code["WIFI_CONNECTED_STRENGTH"] = 29804] = "WIFI_CONNECTED_STRENGTH";
    Code[Code["MDG_CONNECTED_TO_SERVER"] = 29825] = "MDG_CONNECTED_TO_SERVER";
    Code[Code["MDG_CONNECTION_COUNT"] = 30470] = "MDG_CONNECTION_COUNT";
    Code[Code["SYSTEM_RUNTIME_INFO_RELAY_COUNT"] = 29232] = "SYSTEM_RUNTIME_INFO_RELAY_COUNT";
    Code[Code["SYSTEM_RUNTIME_INFO_RELAY_ON_TIME"] = 29233] = "SYSTEM_RUNTIME_INFO_RELAY_ON_TIME";
    Code[Code["SYSTEM_WIZARD_INFO"] = 29239] = "SYSTEM_WIZARD_INFO";
    Code[Code["SYSTEM_HEATING_INFO"] = 29240] = "SYSTEM_HEATING_INFO";
    Code[Code["SYSTEM_ALARM_INFO"] = 29241] = "SYSTEM_ALARM_INFO";
    Code[Code["SYSTEM_WINDOW_OPEN"] = 29242] = "SYSTEM_WINDOW_OPEN";
    Code[Code["SYSTEM_INFO_FLOOR_SENSOR_CONNECTED"] = 29243] = "SYSTEM_INFO_FLOOR_SENSOR_CONNECTED";
    Code[Code["SYSTEM_INFO_FORECAST_ENABLED"] = 29244] = "SYSTEM_INFO_FORECAST_ENABLED";
    Code[Code["SYSTEM_INFO_BREAKOUT"] = 29245] = "SYSTEM_INFO_BREAKOUT";
    Code[Code["SYSTEM_INFO_WINDOW_OPEN_DETECTION"] = 29246] = "SYSTEM_INFO_WINDOW_OPEN_DETECTION";
    Code[Code["SYSTEM_UI_BRIGTHNESS"] = 29247] = "SYSTEM_UI_BRIGTHNESS";
    Code[Code["SYSTEM_ROOM_NAME"] = 29250] = "SYSTEM_ROOM_NAME";
    Code[Code["SYSTEM_HOUSE_NAME"] = 29251] = "SYSTEM_HOUSE_NAME";
    Code[Code["SYSTEM_UI_SAFETY_LOCK"] = 29268] = "SYSTEM_UI_SAFETY_LOCK";
    Code[Code["HEATING_TEMPERATURE_FLOOR"] = 29298] = "HEATING_TEMPERATURE_FLOOR";
    Code[Code["HEATING_TEMPERATURE_ROOM"] = 29299] = "HEATING_TEMPERATURE_ROOM";
    Code[Code["HEATING_LOW_TEMPERATURE_WARNING"] = 29300] = "HEATING_LOW_TEMPERATURE_WARNING";
    Code[Code["SCHEDULER_CONTROL_INFO"] = 29328] = "SCHEDULER_CONTROL_INFO";
    Code[Code["SCHEDULER_CONTROL_MODE"] = 29329] = "SCHEDULER_CONTROL_MODE";
    Code[Code["SCHEDULER_SETPOINT_COMFORT"] = 29330] = "SCHEDULER_SETPOINT_COMFORT";
    Code[Code["SCHEDULER_SETPOINT_ECONOMY"] = 29331] = "SCHEDULER_SETPOINT_ECONOMY";
    Code[Code["SCHEDULER_SETPOINT_MANUAL"] = 29332] = "SCHEDULER_SETPOINT_MANUAL";
    Code[Code["SCHEDULER_SETPOINT_AWAY"] = 29333] = "SCHEDULER_SETPOINT_AWAY";
    Code[Code["SCHEDULER_SETPOINT_FROST_PROTECTION"] = 29334] = "SCHEDULER_SETPOINT_FROST_PROTECTION";
    Code[Code["SCHEDULER_SETPOINT_FLOOR_COMFORT"] = 29335] = "SCHEDULER_SETPOINT_FLOOR_COMFORT";
    Code[Code["SCHEDULER_SETPOINT_FLOOR_COMFORT_ENABLED"] = 29336] = "SCHEDULER_SETPOINT_FLOOR_COMFORT_ENABLED";
    Code[Code["SCHEDULER_SETPOINT_MAX_FLOOR"] = 29337] = "SCHEDULER_SETPOINT_MAX_FLOOR";
    Code[Code["SCHEDULER_SETPOINT_TEMPORARY"] = 29338] = "SCHEDULER_SETPOINT_TEMPORARY";
    Code[Code["SCHEDULER_AWAY_ISPLANNED"] = 29339] = "SCHEDULER_AWAY_ISPLANNED";
    Code[Code["SCHEDULER_AWAY"] = 29340] = "SCHEDULER_AWAY";
    Code[Code["LOG_ENERGY_CONSUMPTION_TOTAL"] = 29377] = "LOG_ENERGY_CONSUMPTION_TOTAL";
    Code[Code["LOG_ENERGY_CONSUMPTION_30DAYS"] = 29378] = "LOG_ENERGY_CONSUMPTION_30DAYS";
    Code[Code["LOG_ENERGY_CONSUMPTION_7DAYS"] = 29379] = "LOG_ENERGY_CONSUMPTION_7DAYS";
})(Code || (Code = {}));
/** Value of SCHEDULER_CONTROL_INFO: what the thermostat is doing. */
export var ControlState;
(function (ControlState) {
    ControlState[ControlState["CONFIGURING"] = 0] = "CONFIGURING";
    ControlState[ControlState["MANUAL"] = 1] = "MANUAL";
    ControlState[ControlState["AT_HOME"] = 2] = "AT_HOME";
    ControlState[ControlState["AWAY"] = 3] = "AWAY";
    ControlState[ControlState["VACATION"] = 4] = "VACATION";
    ControlState[ControlState["FATAL"] = 5] = "FATAL";
    ControlState[ControlState["PAUSE"] = 6] = "PAUSE";
    ControlState[ControlState["OFF"] = 7] = "OFF";
    ControlState[ControlState["AT_HOME_OVERRIDE"] = 8] = "AT_HOME_OVERRIDE";
})(ControlState || (ControlState = {}));
/** Commands written to SCHEDULER_CONTROL_MODE. */
export var ControlMode;
(function (ControlMode) {
    ControlMode[ControlMode["WEEKLY_SCHEDULE_ON"] = 0] = "WEEKLY_SCHEDULE_ON";
    ControlMode[ControlMode["WEEKLY_SCHEDULE_OFF"] = 1] = "WEEKLY_SCHEDULE_OFF";
    ControlMode[ControlMode["OFF_STATE_ON"] = 2] = "OFF_STATE_ON";
    ControlMode[ControlMode["OFF_STATE_OFF"] = 3] = "OFF_STATE_OFF";
    ControlMode[ControlMode["FROST_PROTECTION_ON"] = 4] = "FROST_PROTECTION_ON";
    ControlMode[ControlMode["FROST_PROTECTION_OFF"] = 5] = "FROST_PROTECTION_OFF";
    ControlMode[ControlMode["TEMPORARY_HOME_ON"] = 6] = "TEMPORARY_HOME_ON";
    ControlMode[ControlMode["TEMPORARY_HOME_OFF"] = 7] = "TEMPORARY_HOME_OFF";
})(ControlMode || (ControlMode = {}));
/** Bits of SYSTEM_ALARM_INFO. */
export var Alarm;
(function (Alarm) {
    Alarm[Alarm["DISCONNECTED"] = 1] = "DISCONNECTED";
    Alarm[Alarm["SHORT_CIRCUITED"] = 2] = "SHORT_CIRCUITED";
    Alarm[Alarm["OVERHEAT"] = 4] = "OVERHEAT";
    Alarm[Alarm["UNRECOVERABLE"] = 8] = "UNRECOVERABLE";
})(Alarm || (Alarm = {}));
// regulationType values
export const REGULATION_ROOM = 0;
export const REGULATION_FLOOR = 1;
export const REGULATION_ROOM_AND_FLOOR = 2;
// outputPower is stored in units of 25 W; 255 means an external relay
const POWER_SCALE = 25;
const EXTERNAL_RELAY = 255;
export const CODE_INFO = new Map([
    [Code.GLOBAL_SOFTWAREBUILDREVISION, [MsgClass.DEVICEGLOBAL, 'short']],
    [Code.GLOBAL_SERIALNUMBER, [MsgClass.DEVICEGLOBAL, 'uint']],
    [Code.GLOBAL_HARDWAREREVISION, [MsgClass.DEVICEGLOBAL, 'version']],
    [Code.GLOBAL_SOFTWAREREVISION, [MsgClass.DEVICEGLOBAL, 'version']],
    [Code.WIFI_CONNECTED_STRENGTH, [MsgClass.WIFI, 'short']],
    [Code.MDG_CONNECTED_TO_SERVER, [MsgClass.MDG, 'bool']],
    [Code.MDG_CONNECTION_COUNT, [MsgClass.MDG, 'byte']],
    [Code.SYSTEM_RUNTIME_INFO_RELAY_COUNT, [MsgClass.DOMINION_SYSTEM, 'uint']],
    [Code.SYSTEM_RUNTIME_INFO_RELAY_ON_TIME, [MsgClass.DOMINION_SYSTEM, 'uint']],
    [Code.SYSTEM_WIZARD_INFO, [MsgClass.DOMINION_SYSTEM, 'wizard']],
    [Code.SYSTEM_HEATING_INFO, [MsgClass.DOMINION_SYSTEM, 'bool']],
    [Code.SYSTEM_ALARM_INFO, [MsgClass.DOMINION_SYSTEM, 'byte']],
    [Code.SYSTEM_WINDOW_OPEN, [MsgClass.DOMINION_SYSTEM, 'bool']],
    [Code.SYSTEM_INFO_FLOOR_SENSOR_CONNECTED, [MsgClass.DOMINION_SYSTEM, 'bool']],
    [Code.SYSTEM_INFO_FORECAST_ENABLED, [MsgClass.DOMINION_SYSTEM, 'bool']],
    [Code.SYSTEM_INFO_BREAKOUT, [MsgClass.DOMINION_SYSTEM, 'bool']],
    [Code.SYSTEM_INFO_WINDOW_OPEN_DETECTION, [MsgClass.DOMINION_SYSTEM, 'bool']],
    [Code.SYSTEM_UI_BRIGTHNESS, [MsgClass.DOMINION_SYSTEM, 'byte']],
    [Code.SYSTEM_ROOM_NAME, [MsgClass.DOMINION_SYSTEM, 'string']],
    [Code.SYSTEM_HOUSE_NAME, [MsgClass.DOMINION_SYSTEM, 'string']],
    [Code.SYSTEM_UI_SAFETY_LOCK, [MsgClass.DOMINION_SYSTEM, 'bool']],
    [Code.HEATING_TEMPERATURE_FLOOR, [MsgClass.DOMINION_HEATING, 'decimal']],
    [Code.HEATING_TEMPERATURE_ROOM, [MsgClass.DOMINION_HEATING, 'decimal']],
    [Code.HEATING_LOW_TEMPERATURE_WARNING, [MsgClass.DOMINION_HEATING, 'decimal']],
    [Code.SCHEDULER_CONTROL_INFO, [MsgClass.DOMINION_SCHEDULER, 'byte']],
    [Code.SCHEDULER_CONTROL_MODE, [MsgClass.DOMINION_SCHEDULER, 'byte']],
    [Code.SCHEDULER_SETPOINT_COMFORT, [MsgClass.DOMINION_SCHEDULER, 'decimal']],
    [Code.SCHEDULER_SETPOINT_ECONOMY, [MsgClass.DOMINION_SCHEDULER, 'decimal']],
    [Code.SCHEDULER_SETPOINT_MANUAL, [MsgClass.DOMINION_SCHEDULER, 'decimal']],
    [Code.SCHEDULER_SETPOINT_AWAY, [MsgClass.DOMINION_SCHEDULER, 'decimal']],
    [Code.SCHEDULER_SETPOINT_FROST_PROTECTION, [MsgClass.DOMINION_SCHEDULER, 'decimal']],
    [Code.SCHEDULER_SETPOINT_FLOOR_COMFORT, [MsgClass.DOMINION_SCHEDULER, 'decimal']],
    [Code.SCHEDULER_SETPOINT_FLOOR_COMFORT_ENABLED, [MsgClass.DOMINION_SCHEDULER, 'bool']],
    [Code.SCHEDULER_SETPOINT_MAX_FLOOR, [MsgClass.DOMINION_SCHEDULER, 'decimal']],
    [Code.SCHEDULER_SETPOINT_TEMPORARY, [MsgClass.DOMINION_SCHEDULER, 'decimal']],
    [Code.SCHEDULER_AWAY_ISPLANNED, [MsgClass.DOMINION_SCHEDULER, 'bool']],
    [Code.LOG_ENERGY_CONSUMPTION_TOTAL, [MsgClass.DOMINION_LOGS, 'uint']],
    [Code.LOG_ENERGY_CONSUMPTION_30DAYS, [MsgClass.DOMINION_LOGS, 'uint']],
    [Code.LOG_ENERGY_CONSUMPTION_7DAYS, [MsgClass.DOMINION_LOGS, 'uint']],
]);
const HEADER_SIZE = 4;
/** Split received data into [class, code, payload]; many may be merged. */
export function* iterPackets(data) {
    let pos = 0;
    while (data.length - pos >= HEADER_SIZE) {
        const msgClass = data[pos];
        const code = data.readUInt16LE(pos + 1);
        const length = data[pos + 3];
        const end = pos + HEADER_SIZE + length;
        if (end > data.length) {
            break; // Malformed tail; drop it
        }
        yield [msgClass, code, data.subarray(pos + HEADER_SIZE, end)];
        pos = end;
    }
}
/** Decode a payload of a known type; throws RangeError when it is too short. */
export function decodeValue(kind, payload) {
    switch (kind) {
        case 'decimal': {
            const raw = payload.readInt16LE(0);
            return raw === -0x8000 ? null : raw / 100;
        }
        case 'bool':
            return payload.readUInt8(0) !== 0;
        case 'byte':
            return payload.readUInt8(0);
        case 'short':
            return payload.readInt16LE(0);
        case 'uint':
            return payload.readUInt32LE(0);
        case 'version': {
            const raw = payload.readUInt16LE(0);
            return `${raw >> 8}.${raw & 0xff}`;
        }
        case 'string': {
            const length = payload.readUInt8(0);
            const text = payload.subarray(1, 1 + length);
            const zero = text.indexOf(0);
            return (zero >= 0 ? text.subarray(0, zero) : text).toString('utf8');
        }
        case 'wizard': {
            // Installer setup, sent as an array: length byte, then sensor type,
            // regulation type, flooring type, room type, output power.
            const power = payload.readUInt8(5);
            return {
                sensorType: payload[1],
                regulationType: payload[2],
                flooringType: payload[3],
                roomType: payload[4],
                outputPower: power === EXTERNAL_RELAY ? null : power * POWER_SCALE,
            };
        }
    }
}
function header(code, payload) {
    const msgClass = CODE_INFO.get(code)?.[0] ?? MsgClass.DOMINION_SCHEDULER;
    const head = Buffer.alloc(HEADER_SIZE);
    head.writeUInt8(msgClass, 0);
    head.writeUInt16LE(code, 1);
    head.writeUInt8(payload.length, 3);
    return Buffer.concat([head, payload]);
}
/** Ask the thermostat to report a value. */
export function readRequest(code) {
    return Buffer.concat([Buffer.from([1]), header(code, Buffer.alloc(0))]);
}
/**
 * The only values this plugin ever writes, with their exact payload sizes.
 *
 * The thermostat keeps its settings in fixed-size slots and does not check
 * what it is sent: a payload of the wrong size, or a write to a setting the
 * firmware does not expect to change, can corrupt its configuration or
 * crash it (see the warnings in OpenSDG/DEVIComm and the openHAB binding).
 * So every write goes through this list, and each is one the DEVIsmart app
 * and the openHAB binding make. Installer settings (heater power, sensor
 * type, floor limits) are never written.
 */
export const WRITABLE = new Map([
    [Code.SCHEDULER_CONTROL_MODE, 1],
    [Code.SCHEDULER_SETPOINT_COMFORT, 2],
    [Code.SCHEDULER_SETPOINT_ECONOMY, 2],
    [Code.SCHEDULER_SETPOINT_MANUAL, 2],
    [Code.SCHEDULER_SETPOINT_AWAY, 2],
    [Code.SCHEDULER_SETPOINT_FROST_PROTECTION, 2],
    [Code.SCHEDULER_SETPOINT_TEMPORARY, 2],
    [Code.SCHEDULER_AWAY_ISPLANNED, 1],
    [Code.SCHEDULER_AWAY, 14],
]);
/** Setpoints the DEVIsmart app allows, in °C. */
export const SETPOINT_MIN = 5;
export const SETPOINT_MAX = 35;
/** Set a value on the thermostat; refuses anything outside WRITABLE. */
export function write(code, payload) {
    const size = WRITABLE.get(code);
    if (size === undefined) {
        throw new Error(`Refusing to write ${Code[code] ?? code}: not a setting this plugin changes`);
    }
    if (payload.length !== size) {
        throw new Error(`Refusing to write ${Code[code]}: ${payload.length} bytes instead of ${size}`);
    }
    return Buffer.concat([Buffer.from([0]), header(code, payload)]);
}
export function writeDecimal(code, value) {
    if (!Number.isFinite(value) || value < SETPOINT_MIN || value > SETPOINT_MAX) {
        throw new Error(`Refusing to write ${Code[code]}: ${value} °C is outside ${SETPOINT_MIN} to ${SETPOINT_MAX} °C`);
    }
    const payload = Buffer.alloc(2);
    payload.writeInt16LE(Math.round(value * 100));
    return write(code, payload);
}
export function writeBool(code, value) {
    return write(code, Buffer.from([value ? 1 : 0]));
}
/** Write a SCHEDULER_CONTROL_MODE command; only known commands pass. */
export function writeControlMode(mode) {
    if (!Object.values(ControlMode).includes(mode)) {
        throw new Error(`Refusing to write unknown control mode ${String(mode)}`);
    }
    return write(Code.SCHEDULER_CONTROL_MODE, Buffer.from([mode]));
}
/** Clear the vacation period (two 'invalid date' entries). */
export function writeAwayCleared() {
    return write(Code.SCHEDULER_AWAY, Buffer.alloc(14));
}
//# sourceMappingURL=dominion.js.map