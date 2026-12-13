import { TimeoutError } from './errors.js';
/** Reject with TimeoutError when the promise has not settled within ms. */
export function withTimeout(promise, ms, message = 'Timed out') {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(message)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A promise with its resolve and reject exposed. */
export class Deferred {
    promise;
    resolve;
    reject;
    settled = false;
    constructor() {
        this.promise = new Promise((resolve, reject) => {
            this.resolve = (value) => {
                this.settled = true;
                resolve(value);
            };
            this.reject = (reason) => {
                this.settled = true;
                reject(reason);
            };
        });
        // Callers may never await it; don't report unhandled rejections for that
        this.promise.catch(() => undefined);
    }
}
//# sourceMappingURL=util.js.map