/**
 * TypeScript client for the SecureDeviceGrid (SDG) protocol.
 *
 * A port of devireg-ha's Python client, itself a port of the client side of
 * OpenSDG by Pavel Fedin (Sonic-Amiga): https://github.com/Sonic-Amiga/opensdg
 * (GPL-3.0). SecureDeviceGrid is proprietary technology of Trifork; this
 * project is not affiliated with or endorsed by Danfoss or Trifork.
 */
export * from './errors.js';
export { GRID_HOSTNAME, Grid, generatePrivateKey, publicKey, PROTOCOL_DOMINION } from './grid.js';
export { silentLog } from './log.js';
export { Tunnel } from './tunnel.js';
//# sourceMappingURL=index.js.map