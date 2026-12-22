/**
 * Pairing helpers shared by the Homebridge UI server and the CLI: they turn
 * pairing errors into messages a user can act on.
 */

import {
  AppClosedConnection,
  CannotConnect,
  DeviRegError,
  InvalidOtp,
  KeyNotAccepted,
  MAX_NAME,
  type PairingResult,
  checkThermostats,
  generatePrivateKey,
  pair,
  parseDeviConfig,
} from './api.js';
import { type Log, silentLog } from './sdg/log.js';

export { generatePrivateKey };

/** A pairing problem, with a message meant for the user. */
export class PairingError extends Error {}

export function describeError(err: unknown): string {
  if (err instanceof InvalidOtp) {
    return 'The code was not accepted. Codes expire quickly: generate a new one in the DEVIsmart app and try again.';
  }
  if (err instanceof AppClosedConnection) {
    return (
      'The DEVIsmart app did not send the house. Keep the app open on the Share house screen until pairing ' +
      'finishes, then try again with a new code.'
    );
  }
  if (err instanceof KeyNotAccepted) {
    return 'None of the thermostats accepted that key. Check the file is from the same house.';
  }
  if (err instanceof CannotConnect) {
    return `Could not reach the Danfoss cloud: ${err.message}`;
  }
  if (err instanceof DeviRegError) {
    return err.message;
  }
  return `Unexpected error: ${(err as Error)?.message ?? err}`;
}

/** Pair with the DEVIsmart app; throws PairingError with a readable message. */
export async function pairWithOtp(
  otp: string,
  userName: string,
  privateKey: Buffer,
  log: Log = silentLog,
): Promise<PairingResult> {
  try {
    return await pair(otp, userName.trim().slice(0, MAX_NAME) || 'Homebridge', { privateKey, log });
  } catch (err) {
    log.warn(`Pairing failed: ${(err as Error).message}`);
    throw new PairingError(describeError(err));
  }
}

/** Check and import a devi_config.json; throws PairingError with a readable message. */
export async function importDeviConfig(text: string, log: Log = silentLog): Promise<PairingResult> {
  let result: PairingResult;
  try {
    result = parseDeviConfig(text);
  } catch (err) {
    throw new PairingError(`That is not a usable devi_config.json: ${(err as Error).message}`);
  }
  try {
    await checkThermostats(result.privateKey, result.rooms, { log });
  } catch (err) {
    throw new PairingError(describeError(err));
  }
  return result;
}
