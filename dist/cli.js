#!/usr/bin/env node
/**
 * devireg-pair: pair with the DEVIsmart app from a terminal and print the
 * Homebridge platform config. Use it when the Homebridge UI isn't available.
 *
 *   npx devireg-pair [--name Homebridge] [--otp 123-456-789]
 *   npx devireg-pair --import devi_config.json
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { PairingError, generatePrivateKey, importDeviConfig, pairWithOtp } from './pairing.js';
import { PLATFORM_NAME } from './settings.js';
const log = {
    debug: () => undefined,
    info: (message) => console.error(message),
    warn: (message) => console.error(message),
    error: (message) => console.error(message),
};
async function main() {
    const { values } = parseArgs({
        options: {
            otp: { type: 'string' },
            name: { type: 'string', default: 'Homebridge' },
            import: { type: 'string' },
            help: { type: 'boolean', short: 'h' },
        },
    });
    if (values.help) {
        console.log('Usage: devireg-pair [--name NAME] [--otp CODE] | --import devi_config.json');
        return 0;
    }
    let result;
    try {
        if (values.import) {
            result = await importDeviConfig(readFileSync(values.import, 'utf8'), log);
        }
        else {
            let otp = values.otp;
            if (!otp) {
                console.error('In the DEVIsmart app open Settings > Share house > Generate OTP, and keep the app open.');
                const rl = createInterface({ input: process.stdin, output: process.stderr });
                otp = await rl.question('One-time code: ');
                rl.close();
            }
            console.error('Pairing, this can take up to a minute...');
            result = await pairWithOtp(otp, values.name ?? 'Homebridge', generatePrivateKey(), log);
        }
    }
    catch (err) {
        console.error(err instanceof PairingError ? err.message : err);
        return 1;
    }
    console.error(`Paired with ${result.houseName}: ${result.rooms.map((r) => r.name).join(', ')}`);
    console.error('Add this to the "platforms" list of your Homebridge config.json:');
    console.log(JSON.stringify({
        platform: PLATFORM_NAME,
        name: 'DEVIreg Smart',
        privateKey: result.privateKey,
        houseName: result.houseName,
        rooms: result.rooms,
    }, null, 2));
    return 0;
}
process.exitCode = await main();
//# sourceMappingURL=cli.js.map