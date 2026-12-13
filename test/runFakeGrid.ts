/**
 * Start a simulated grid with one thermostat, for trying the plugin in a
 * real Homebridge: DEVIREG_GRID_SERVERS=127.0.0.1:<port> homebridge ...
 * Prints the port, the thermostat's peer ID and a private key to use.
 */
import { generatePrivateKey } from '../src/sdg/grid.js';
import { Code, ControlState } from '../src/dominion.js';
import { FakeGrid, FakeThermostat, int16, packet, uint32 } from './fakeSdg.js';

const thermostat = new FakeThermostat(
  Buffer.concat([
    packet(Code.HEATING_TEMPERATURE_ROOM, int16(2150)),
    packet(Code.HEATING_TEMPERATURE_FLOOR, int16(2340)),
    packet(Code.SCHEDULER_CONTROL_INFO, Buffer.from([ControlState.AT_HOME])),
    packet(Code.SCHEDULER_SETPOINT_COMFORT, int16(2200)),
    packet(Code.SCHEDULER_SETPOINT_MANUAL, int16(2100)),
    packet(Code.SYSTEM_HEATING_INFO, Buffer.from([1])),
    packet(Code.SYSTEM_WIZARD_INFO, Buffer.from([5, 1, 1, 0, 0, 40])),
    packet(Code.SYSTEM_RUNTIME_INFO_RELAY_ON_TIME, uint32(36_000)),
    packet(Code.GLOBAL_SERIALNUMBER, uint32(123456)),
    packet(Code.GLOBAL_SOFTWAREREVISION, Buffer.from([127, 1])),
  ]),
);
const grid = new FakeGrid(thermostat);
const [[, port]] = await grid.start();
console.log(JSON.stringify({ port, peerId: thermostat.peerId, privateKey: generatePrivateKey().toString('hex') }));
setInterval(() => {
  const n = thermostat.received.length;
  if (n) {
    console.log('received', thermostat.received.splice(0, n).map((b) => b.toString('hex')).join(' '));
  }
}, 500);
