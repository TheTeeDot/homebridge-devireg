import { DeviRegHouse, isHexKey } from './api.js';
import { ThermostatAccessory } from './accessory.js';
import { MatterThermostat } from './matter.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
/** Longest offlineAfter honoured, in minutes. */
const MAX_OFFLINE_AFTER = 24 * 60;
/**
 * Grid servers to use instead of DNS, as "host:port,host:port". For testing
 * against a simulated grid only.
 */
function serversFromEnv() {
    const value = process.env.DEVIREG_GRID_SERVERS;
    if (!value) {
        return undefined;
    }
    return value.split(',').map((entry) => {
        const [host, port] = entry.trim().split(':');
        return [host, Number(port)];
    });
}
/** One DEVIreg Smart house, shared from the DEVIsmart app. */
export class DeviRegPlatform {
    log;
    config;
    api;
    Service;
    Characteristic;
    cached = new Map();
    cachedMatter = new Map();
    handlers = [];
    house = null;
    constructor(log, config, api) {
        this.log = log;
        this.config = config;
        this.api = api;
        this.Service = api.hap.Service;
        this.Characteristic = api.hap.Characteristic;
        api.on('didFinishLaunching', () => {
            this.start().catch((err) => this.log.error(`Could not start: ${err.stack ?? err}`));
        });
        api.on('shutdown', () => {
            void this.house?.stop();
        });
    }
    /** Called by Homebridge for each HomeKit accessory restored from its cache. */
    configureAccessory(accessory) {
        this.cached.set(accessory.UUID, accessory);
    }
    /** Called by Homebridge for each Matter accessory restored from its cache. */
    configureMatterAccessory(accessory) {
        this.cachedMatter.set(accessory.UUID, accessory);
    }
    /** True to publish over Matter, false for HomeKit (HAP). */
    useMatter() {
        const publishAs = this.config.publishAs ?? 'auto';
        const available = this.api.matter !== undefined;
        if (publishAs === 'hap') {
            return false;
        }
        if (publishAs === 'matter' && !available) {
            this.log.warn('publishAs is "matter", but Matter is not enabled for this bridge (it needs Homebridge 2 with Matter ' +
                'turned on for this child bridge). Publishing over HomeKit instead.');
            return false;
        }
        return available;
    }
    rooms() {
        const { privateKey, rooms } = this.config;
        if (!isHexKey(privateKey) || !Array.isArray(rooms) || !rooms.length) {
            this.log.warn('Not paired yet. Open this plugin\'s settings in the Homebridge UI and pair with the DEVIsmart app ' +
                '(Settings > Share house > Generate OTP), or run "npx devireg-pair".');
            return null;
        }
        const seen = new Set();
        const out = [];
        rooms.forEach((room, index) => {
            if (!isHexKey(room?.peerId)) {
                this.log.warn(`Room ${index + 1} has no valid peerId (64 hex characters); skipped`);
                return;
            }
            const peerId = room.peerId.trim().toLowerCase();
            if (seen.has(peerId)) {
                return;
            }
            seen.add(peerId);
            const heaterPower = Number(room.heaterPower);
            out.push({
                peerId,
                name: String(room.name ?? '').trim() || `Thermostat ${index + 1}`,
                ...(Number.isFinite(heaterPower) && heaterPower > 0 && { heaterPower }),
            });
        });
        return out.length ? out : null;
    }
    async start() {
        const rooms = this.rooms() ?? [];
        const matter = this.useMatter();
        const house = rooms.length
            ? new DeviRegHouse(this.config.privateKey.trim().toLowerCase(), rooms, { log: this.log, servers: serversFromEnv() })
            : null;
        const offlineAfter = Number(this.config.offlineAfter ?? 2);
        if (house && Number.isFinite(offlineAfter) && offlineAfter >= 0) {
            // Capped at a day: a timer longer than about 24.8 days fires at once
            const grace = Math.round(Math.min(offlineAfter, MAX_OFFLINE_AFTER) * 60_000);
            for (const thermostat of house.thermostats.values()) {
                thermostat.offlineGrace = grace;
            }
        }
        this.house = house;
        // HomeKit (HAP)
        const wantedHap = new Set();
        if (house && !matter) {
            for (const room of rooms) {
                const uuid = this.api.hap.uuid.generate(`devireg:${room.peerId}`);
                wantedHap.add(uuid);
                const existing = this.cached.get(uuid);
                const accessory = existing ?? new this.api.platformAccessory(room.name, uuid, this.api.hap.Categories.THERMOSTAT);
                accessory.context.peerId = room.peerId;
                this.handlers.push(new ThermostatAccessory(this, accessory, house.thermostats.get(room.peerId)));
                if (existing) {
                    this.api.updatePlatformAccessories([accessory]);
                }
                else {
                    this.log.info(`Adding thermostat ${room.name} (HomeKit)`);
                    this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
                    this.cached.set(uuid, accessory);
                }
            }
        }
        // Until it is paired (or while the key is invalid) keep what is cached,
        // so a config mistake does not drop the thermostats from Home and their
        // rooms, scenes and automations with them
        const staleHap = house ? [...this.cached.values()].filter((accessory) => !wantedHap.has(accessory.UUID)) : [];
        if (staleHap.length) {
            staleHap.forEach((accessory) => {
                this.log.info(`Removing HomeKit accessory ${accessory.displayName}`);
                this.cached.delete(accessory.UUID);
            });
            this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, staleHap);
        }
        // Matter
        const wantedMatter = new Set();
        if (house && matter && this.api.matter) {
            const api = this.api.matter;
            for (const room of rooms) {
                const uuid = MatterThermostat.uuidFor(api, room.peerId);
                const cached = this.cachedMatter.get(uuid)?.context;
                const handler = new MatterThermostat(api, this.config, house.thermostats.get(room.peerId), this.log, cached);
                handler.uuids.forEach((id) => wantedMatter.add(id));
                this.handlers.push(handler);
                if (!cached) {
                    this.log.info(`Adding thermostat ${room.name} (Matter)`);
                }
                try {
                    await handler.register();
                }
                catch (err) {
                    this.log.error(`Could not register ${room.name} with Matter: ${err.message}`);
                }
            }
        }
        const staleMatter = house
            ? [...this.cachedMatter.values()].filter((accessory) => !wantedMatter.has(accessory.UUID))
            : [];
        if (staleMatter.length && this.api.matter) {
            staleMatter.forEach((accessory) => {
                this.log.info(`Removing Matter accessory ${accessory.displayName}`);
                this.cachedMatter.delete(accessory.UUID);
            });
            try {
                await this.api.matter.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, staleMatter);
            }
            catch (err) {
                this.log.warn(`Could not remove old Matter accessories: ${err.message}`);
            }
        }
        if (house) {
            this.log.info(`Connecting to ${rooms.length} thermostat(s) through the Danfoss cloud (${matter ? 'Matter' : 'HomeKit'})`);
            house.start();
        }
    }
}
//# sourceMappingURL=platform.js.map