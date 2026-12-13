// Server side of the plugin's settings page in the Homebridge UI: pairs with
// the DEVIsmart app, or checks an imported devi_config.json.
import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';

import { PairingError, generatePrivateKey, importDeviConfig, pairWithOtp } from '../dist/pairing.js';

// Pairing is rare and hard to debug from afar, so every step goes to the log
const log = {
  debug: (message) => console.log(`[DeviReg pairing] ${message}`),
  info: (message) => console.log(`[DeviReg pairing] ${message}`),
  warn: (message) => console.warn(`[DeviReg pairing] ${message}`),
  error: (message) => console.error(`[DeviReg pairing] ${message}`),
};

class DeviRegUiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    // One key for every attempt on this page, so the app sees the same
    // client when the user tries again with a fresh code
    this.privateKey = generatePrivateKey();

    this.onRequest('/pair', async ({ otp, name } = {}) => {
      try {
        const result = await pairWithOtp(String(otp ?? ''), String(name ?? ''), this.privateKey, log);
        this.privateKey = generatePrivateKey();
        return result;
      } catch (err) {
        throw new RequestError(err instanceof PairingError ? err.message : String(err), {});
      }
    });

    this.onRequest('/import', async ({ text } = {}) => {
      try {
        return await importDeviConfig(String(text ?? ''), log);
      } catch (err) {
        throw new RequestError(err instanceof PairingError ? err.message : String(err), {});
      }
    });

    this.ready();
  }
}

(() => new DeviRegUiServer())();
