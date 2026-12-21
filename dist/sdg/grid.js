/** Grid connection: the control channel used to reach peers and to pair. */
import { randomBytes } from 'node:crypto';
import { promises as dns } from 'node:dns';
import { randomKey, scalarMult, scalarMultBase, sha512, xsalsa20Xor } from './crypto.js';
import { ConnectionClosed, ConnectionRefused, PairingFailed, PeerSilent, ProtocolError, SDGError, TimeoutError, } from './errors.js';
import { silentLog } from './log.js';
import * as proto from './proto.js';
import { DEFAULT_TIMEOUT, PROTOCOL_VERSION_MAJOR, PROTOCOL_VERSION_MINOR, Tunnel } from './tunnel.js';
import { Deferred, sleep, withTimeout } from './util.js';
// The grid servers are looked up by name at every connection, so new or
// moved servers are picked up without a release.
export const GRID_HOSTNAME = 'mdg-danfoss.hosted.trifork.com';
export const GRID_PORT = 443;
const DNS_TIMEOUT = 5_000;
/** A house configuration is a few kB; refuse an absurd announced size. */
const MAX_HOUSE_CONFIG = 1_000_000;
const MSG_PROTOCOL_VERSION = 1;
const MSG_PING = 4;
const MSG_PONG = 5;
const MSG_CALL_REMOTE = 10;
const MSG_REMOTE_REPLY = 11;
const MSG_INCOMING_CALL = 12;
const MSG_INCOMING_CALL_REPLY = 13;
const MSG_PAIRINGS_REPLY = 21;
const MSG_PAIRINGS = 22;
const MSG_PAIR_REMOTE = 32;
const MSG_PAIR_REMOTE_REPLY = 33;
const MSG_PAIRING_CHALLENGE = 3;
const MSG_PAIRING_RESPONSE = 4;
const MSG_PAIRING_RESULT = 5;
const PROTOCOL_VERSION_MAGIC = 0xf09d8ca8;
const MIN_OTP_LENGTH = 7;
export const PROTOCOL_DOMINION = 'dominion-1.0';
export const PROTOCOL_CONFIGURATION = 'dominion-configuration-1.0';
/** Timings, in ms; tests shorten them. */
export const timing = {
    /** How long one grid server gets to accept us before we try the next. */
    serverTimeout: 5_000,
    /**
     * Waits between attempts to fetch the house from the phone. Right after
     * pairing the relay or the app often turns the first call down.
     */
    configRetryDelays: [1_000, 2_000, 3_000, 4_000],
    /** How long to wait in total for the house after pairing. */
    configTimeout: 60_000,
    /** Order in which grid servers are tried. */
    shuffle,
    /** How long to wait for the iOS app to call back after pairing. */
    callbackTimeout: 30_000,
    /** How often the grid is pinged. */
    pingInterval: 30_000,
    /**
     * How long without a PONG before the grid connection counts as dead. A
     * connection can die without the socket noticing (a router dropping it, a
     * laptop asleep), and the grid must then be replaced.
     */
    pongTimeout: 75_000,
};
/** At most this many calls wait for an answer; pairing expects one. */
const MAX_PENDING_CALLS = 4;
/** Calls kept for the pairing log; older ones are dropped so the list can't grow without end. */
const MAX_LOGGED_CALLS = 16;
/** Look up the grid servers (IPv4). */
export async function resolveServers(log = silentLog) {
    let addresses;
    try {
        addresses = await withTimeout(dns.lookup(GRID_HOSTNAME, { family: 4, all: true }), DNS_TIMEOUT);
    }
    catch (err) {
        throw new SDGError(`Could not look up the Danfoss grid servers (${GRID_HOSTNAME}): ${err.message}`);
    }
    const servers = [...new Set(addresses.map((a) => a.address))].map((host) => [host, GRID_PORT]);
    if (!servers.length) {
        throw new SDGError(`Could not look up the Danfoss grid servers (${GRID_HOSTNAME}): no addresses`);
    }
    log.debug(`${GRID_HOSTNAME} has ${servers.length} grid servers`);
    return servers;
}
/** Create a new long-term Curve25519 secret key. */
export function generatePrivateKey() {
    return randomKey();
}
/** Our peer ID is the public key matching the private key. */
export function publicKey(privateKey) {
    return scalarMultBase(privateKey);
}
/** Answer MSG_PAIRING_CHALLENGE; returns [response, expected result]. */
export function pairingResponse(otp, myKey, peerKey, sessionKey, challenge) {
    if (challenge.length < 97) {
        throw new ProtocolError('Short pairing challenge');
    }
    const x = challenge.subarray(1, 33);
    const nonce = challenge.subarray(33, 65);
    const y = challenge.subarray(65, 97);
    const digest = sha512(Buffer.from(otp), myKey, peerKey);
    const key = sha512(digest, nonce);
    const unmasked = xsalsa20Xor(y, nonce.subarray(0, 24), key.subarray(0, 32));
    const p1 = scalarMult(unmasked, scalarMultBase(sessionKey));
    const rnd = randomBytes(32);
    const responseX = scalarMult(rnd, p1);
    const shared = scalarMult(rnd, x);
    const responseY = sha512(sha512(x), shared).subarray(0, 32);
    const expected = sha512(sha512(responseX), shared).subarray(0, 32);
    return [Buffer.concat([Buffer.from([MSG_PAIRING_RESPONSE]), responseX, responseY]), expected];
}
function shuffle(items) {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}
/** Connection to the Danfoss SecureDeviceGrid. */
export class Grid {
    options;
    sk;
    pk;
    log;
    tunnel = null;
    pinger = null;
    requests = new Map();
    requestId = 0;
    pingSeq = 0;
    pingDelay;
    lastPing = 0;
    lastPong = 0;
    connectedDeferred = null;
    /** Calls other peers made to us, as [peer ID, protocol]. */
    incomingCalls = [];
    /** Why each attempt of the last fetchHouseConfig failed. */
    configErrors = [];
    configRequestSent = false;
    acceptingCalls = false;
    pendingCalls = [];
    callWaiter = null;
    pairingsSequence = 0;
    constructor(privateKey, options = {}) {
        this.options = options;
        this.sk = privateKey;
        this.pk = publicKey(privateKey);
        this.log = options.log ?? silentLog;
    }
    get peerId() {
        return this.pk;
    }
    get connected() {
        return this.tunnel !== null && !this.tunnel.closed;
    }
    /** Connect to one of the grid servers, trying them in random order. */
    async connect(timeout = DEFAULT_TIMEOUT) {
        const servers = timing.shuffle(this.options.servers ?? (await resolveServers(this.log)));
        let lastError;
        for (const [host, port] of servers) {
            try {
                this.tunnel = await Tunnel.open(host, port, this.pk, this.sk, {
                    grid: true,
                    timeout: Math.min(timeout, timing.serverTimeout),
                });
                this.log.debug(`Connected to grid server ${host}:${port}`);
                break;
            }
            catch (err) {
                this.log.debug(`Grid server ${host}:${port} failed: ${err.message}`);
                lastError = err;
            }
        }
        if (!this.tunnel) {
            throw new SDGError(`No grid server reachable: ${lastError?.message}`);
        }
        const tunnel = this.tunnel;
        this.connectedDeferred = new Deferred();
        void this.readLoop(tunnel);
        const version = proto.encode([
            [1, proto.FIXED32, PROTOCOL_VERSION_MAGIC],
            [2, proto.VARINT, PROTOCOL_VERSION_MAJOR],
            [3, proto.VARINT, PROTOCOL_VERSION_MINOR],
        ]);
        try {
            this.sendMessage(MSG_PROTOCOL_VERSION, version);
            // Connected once the first PING (sent after version exchange) is answered
            await withTimeout(this.connectedDeferred.promise, timeout, 'Grid handshake timed out');
        }
        catch (err) {
            this.close();
            throw err;
        }
        this.lastPong = Date.now();
        this.pinger = setInterval(() => {
            const silent = Date.now() - this.lastPong;
            if (silent > timing.pongTimeout) {
                this.log.debug(`Grid silent for ${Math.round(silent / 1_000)} s, dropping the connection`);
                this.close();
                this.options.onDisconnect?.();
                return;
            }
            try {
                this.ping();
            }
            catch (err) {
                this.log.debug(`Grid ping failed: ${err.message}`);
            }
        }, timing.pingInterval);
        this.pinger.unref?.();
    }
    close() {
        if (this.pinger) {
            clearInterval(this.pinger);
            this.pinger = null;
        }
        if (this.tunnel) {
            this.tunnel.close();
            this.tunnel = null;
        }
        for (const request of this.requests.values()) {
            if (!request.settled) {
                request.reject(new SDGError('Grid connection closed'));
            }
        }
        this.requests.clear();
    }
    sendMessage(msgType, body) {
        if (!this.tunnel) {
            throw new SDGError('Grid is not connected');
        }
        this.tunnel.send(Buffer.concat([Buffer.from([msgType]), body]));
    }
    ping() {
        const fields = [[1, proto.VARINT, this.pingSeq]];
        if (this.pingDelay !== undefined) {
            fields.push([2, proto.VARINT, this.pingDelay]);
        }
        this.pingSeq += 1;
        this.lastPing = Date.now();
        this.sendMessage(MSG_PING, proto.encode(fields));
    }
    async readLoop(tunnel) {
        try {
            for (;;) {
                this.handle(await tunnel.recv());
            }
        }
        catch (err) {
            if (this.tunnel !== tunnel) {
                return; // Closed on purpose
            }
            this.log.debug(`Grid connection lost: ${err.message}`);
            if (this.connectedDeferred && !this.connectedDeferred.settled) {
                this.connectedDeferred.reject(new SDGError(`Grid handshake failed: ${err.message}`));
            }
            this.close();
            this.options.onDisconnect?.();
        }
    }
    handle(data) {
        if (!data.length) {
            return;
        }
        const msgType = data[0];
        const body = data.subarray(1);
        if (msgType === MSG_PROTOCOL_VERSION) {
            const fields = proto.decode(body);
            if (fields.get(1) !== PROTOCOL_VERSION_MAGIC ||
                fields.get(2) !== PROTOCOL_VERSION_MAJOR ||
                fields.get(3) !== PROTOCOL_VERSION_MINOR) {
                throw new ProtocolError(`Unsupported grid protocol ${JSON.stringify([...fields])}`);
            }
            this.ping();
        }
        else if (msgType === MSG_PONG) {
            this.lastPong = Date.now();
            if (proto.decode(body).get(1) === this.pingSeq - 1) {
                this.pingDelay = Date.now() - this.lastPing;
            }
            if (this.connectedDeferred && !this.connectedDeferred.settled) {
                this.connectedDeferred.resolve();
            }
        }
        else if (msgType === MSG_REMOTE_REPLY || msgType === MSG_PAIR_REMOTE_REPLY) {
            const fields = proto.decode(body);
            const id = proto.numberField(fields, 1) ?? -1;
            const request = this.requests.get(id);
            this.requests.delete(id);
            if (request && !request.settled) {
                request.resolve(fields);
            }
        }
        else if (msgType === MSG_INCOMING_CALL) {
            // Someone calls us. Right after pairing, the iOS DEVIsmart app calls
            // to send the house; the grid routes that call only because we
            // registered the phone as a pairing (see registerPairings).
            let call = null;
            try {
                const fields = proto.decode(body);
                const peer = proto.decode(proto.bytesField(fields, 2));
                const server = proto.decode(proto.bytesField(peer, 4));
                call = {
                    id: proto.numberField(fields, 1) ?? 0,
                    peerId: proto.bytesField(peer, 3).toString(),
                    host: proto.bytesField(server, 1).toString(),
                    port: proto.numberField(server, 2) ?? 0,
                    tunnelId: proto.bytesField(peer, 5),
                    protocol: proto.bytesField(fields, 3).toString(),
                };
            }
            catch {
                this.log.debug(`Undecodable incoming call: ${body.toString('hex')}`);
                return;
            }
            this.incomingCalls.push([call.peerId, call.protocol]);
            if (this.incomingCalls.length > MAX_LOGGED_CALLS) {
                this.incomingCalls.shift();
            }
            if (this.acceptingCalls && this.pendingCalls.length < MAX_PENDING_CALLS) {
                this.log.debug(`Incoming call from ${call.peerId.slice(0, 8)}… with protocol ${call.protocol}`);
                this.pendingCalls.push(call);
                this.callWaiter?.();
            }
            else {
                // Not expecting calls: leave it unanswered, as opensdg_java does
                this.log.info(`Incoming call from ${call.peerId.slice(0, 8)}… with protocol ${call.protocol}, ignored`);
            }
        }
        else if (msgType === MSG_PAIRINGS_REPLY) {
            this.log.debug('The grid confirmed the list of pairings');
        }
        else {
            this.log.debug(`Unhandled grid message ${msgType}: ${body.toString('hex')}`);
        }
    }
    /** Send a call/pair request; return the relay [host, port, tunnel id]. */
    async request(msgType, fields, timeout) {
        const requestId = this.requestId++;
        const deferred = new Deferred();
        this.requests.set(requestId, deferred);
        let reply;
        try {
            this.sendMessage(msgType, proto.encode([[1, proto.VARINT, requestId], ...fields]));
            reply = await withTimeout(deferred.promise, timeout, 'The grid did not answer the request');
        }
        finally {
            this.requests.delete(requestId);
        }
        const code = proto.numberField(reply, 2) ?? 0;
        if (code !== 0 || !reply.has(3)) {
            throw new ConnectionRefused(`Grid refused the connection (code ${reply.get(2)})`);
        }
        const peer = proto.decode(proto.bytesField(reply, 3));
        const server = proto.decode(proto.bytesField(peer, 4));
        return [proto.bytesField(server, 1).toString(), proto.numberField(server, 2) ?? 0, proto.bytesField(peer, 5)];
    }
    /**
     * Tell the grid which peers may call us (message 22). The grid forwards an
     * incoming call only from a peer on this list.
     */
    registerPairings(peerIds) {
        const fields = [[1, proto.VARINT, this.pairingsSequence++]];
        for (const peerId of peerIds) {
            fields.push([2, proto.LENGTH, peerId]);
        }
        this.sendMessage(MSG_PAIRINGS, proto.encode(fields));
        this.log.debug(`Registered ${peerIds.length} pairing(s) with the grid`);
    }
    replyToCall(call, accept) {
        try {
            this.sendMessage(MSG_INCOMING_CALL_REPLY, proto.encode([
                [1, proto.VARINT, call.id],
                [2, proto.VARINT, accept ? 1 : 0],
            ]));
        }
        catch (err) {
            this.log.debug(`Could not answer incoming call ${call.id}: ${err.message}`);
        }
    }
    /** Queue calls from now on, for fetchHouseConfig to answer. */
    startAcceptingCalls() {
        this.acceptingCalls = true;
    }
    /** Refuse queued and future calls, so callers get an answer instead of a timeout. */
    stopAcceptingCalls() {
        this.acceptingCalls = false;
        for (const call of this.pendingCalls.splice(0)) {
            this.replyToCall(call, false);
        }
    }
    /** Wait for the next queued call; null when the time is up or cancelled. */
    async nextCall(deadline, cancel) {
        while (!cancel.cancelled) {
            const call = this.pendingCalls.shift();
            if (call) {
                return call;
            }
            const left = deadline - Date.now();
            if (left <= 0 || !this.connected) {
                return null;
            }
            await new Promise((resolve) => {
                const timer = setTimeout(resolve, Math.min(left, 1_000));
                this.callWaiter = () => {
                    clearTimeout(timer);
                    resolve();
                };
            });
            this.callWaiter = null;
        }
        return null;
    }
    /**
     * Open a tunnel to a peer (thermostat or phone).
     *
     * With verifyPeer, the key the peer presents must equal peerId.
     */
    async connectToPeer(peerId, protocol, timeout = DEFAULT_TIMEOUT, verifyPeer = true) {
        const [host, port, tunnelId] = await this.request(MSG_CALL_REMOTE, [
            [2, proto.LENGTH, peerId.toString('hex')],
            [3, proto.LENGTH, protocol],
        ], timeout);
        this.log.debug(`Relay for ${protocol} is ${host}:${port}`);
        const tunnel = await Tunnel.open(host, port, this.pk, this.sk, { grid: false, tunnelId, timeout });
        // The relay picks the endpoint; make sure it is the peer we asked for.
        // OpenSDG does not check this.
        if (verifyPeer && !tunnel.remoteKey.equals(peerId)) {
            this.log.debug(`Peer key mismatch: asked for ${peerId.toString('hex').slice(0, 8)}…, ` +
                `got ${tunnel.remoteKey.toString('hex').slice(0, 8)}…`);
            tunnel.close();
            throw new ProtocolError('Peer key does not match the requested peer ID');
        }
        return tunnel;
    }
    /** Pair with the phone that generated the OTP; returns the phone's peer ID. */
    async pairRemote(otp, timeout = 60_000) {
        const digits = otp.replace(/\D/g, '');
        if (digits.length < MIN_OTP_LENGTH || digits.length >= 32) {
            throw new RangeError('OTP has the wrong length');
        }
        // Only part of the OTP goes to the server; the rest is proven in the
        // challenge-response below.
        const [host, port, tunnelId] = await this.request(MSG_PAIR_REMOTE, [[2, proto.LENGTH, digits.slice(0, -3)]], DEFAULT_TIMEOUT);
        this.log.debug(`Relay for pairing is ${host}:${port}`);
        // The iOS app calls back within milliseconds of the pairing result, so be
        // ready before pairing completes
        this.startAcceptingCalls();
        const tunnel = await Tunnel.open(host, port, this.pk, this.sk, { grid: false, tunnelId });
        try {
            // The grid routes the phone's call to us only once it is on our list
            this.registerPairings([tunnel.remoteKey]);
            return await withTimeout((async () => {
                let expected = null;
                for (;;) {
                    const data = await tunnel.recv();
                    if (!data.length) {
                        continue;
                    }
                    if (data[0] === MSG_PAIRING_CHALLENGE) {
                        let response;
                        [response, expected] = pairingResponse(digits, this.pk, tunnel.remoteKey, tunnel.sessionKey, data);
                        tunnel.send(response);
                    }
                    else if (data[0] === MSG_PAIRING_RESULT) {
                        if (!expected || !data.subarray(1, 33).equals(expected)) {
                            throw new PairingFailed('Pairing verification failed');
                        }
                        return Buffer.from(tunnel.remoteKey);
                    }
                }
            })(), timeout, 'Pairing timed out');
        }
        finally {
            tunnel.close();
        }
    }
    /**
     * Receive the house configuration from the paired phone.
     *
     * The Android app waits for us to call it, while the iOS app calls us right
     * after pairing. Both are tried at once and the first to deliver the house
     * wins. If both fail, the error of our own call is raised.
     */
    async fetchHouseConfig(phoneId, userName, timeout = timing.configTimeout) {
        this.startAcceptingCalls();
        const cancel = { cancelled: false, tunnels: new Set() };
        const outgoing = this.fetchByCalling(phoneId, userName, timeout, cancel);
        const incoming = this.fetchFromCallback(phoneId, userName, Math.min(timeout, timing.callbackTimeout), cancel);
        try {
            return await new Promise((resolve, reject) => {
                let failures = 0;
                let outgoingError;
                const fail = (err, mine) => {
                    if (mine) {
                        outgoingError = err;
                    }
                    else {
                        this.log.debug(`No house from a call by the app: ${err.message}`);
                    }
                    if (++failures === 2) {
                        reject(outgoingError);
                    }
                };
                outgoing.then(resolve, (err) => fail(err, true));
                incoming.then(resolve, (err) => fail(err, false));
            });
        }
        finally {
            cancel.cancelled = true;
            cancel.tunnels.forEach((tunnel) => tunnel.close());
            this.callWaiter?.();
            this.stopAcceptingCalls();
        }
    }
    /** iOS: answer the phone's call and ask it for the house on that tunnel. */
    async fetchFromCallback(phoneId, userName, timeout, cancel) {
        const deadline = Date.now() + timeout;
        for (;;) {
            const call = await this.nextCall(deadline, cancel);
            if (!call) {
                throw new TimeoutError(cancel.cancelled ? 'Cancelled' : 'The app did not call back');
            }
            const fromPhone = call.protocol === PROTOCOL_CONFIGURATION && call.peerId.toLowerCase() === phoneId.toString('hex');
            this.replyToCall(call, fromPhone);
            if (!fromPhone) {
                this.log.warn(`Refused an unexpected call from ${call.peerId.slice(0, 8)}… (protocol ${call.protocol})`);
                continue;
            }
            this.log.debug(`The app called back through ${call.host}:${call.port}`);
            const tunnel = await Tunnel.accept(call.host, call.port, this.pk, this.sk, call.tunnelId, Math.max(1_000, deadline - Date.now()));
            cancel.tunnels.add(tunnel);
            if (cancel.cancelled) {
                tunnel.close();
                throw new TimeoutError('Cancelled');
            }
            if (!tunnel.remoteKey.equals(phoneId)) {
                this.log.debug(`The call came from key ${tunnel.remoteKey.toString('hex').slice(0, 8)}…, not the paired key`);
            }
            try {
                return await withTimeout(this.requestHouse(tunnel, userName), Math.max(1_000, deadline - Date.now()), 'The app did not send the house');
            }
            finally {
                tunnel.close();
            }
        }
    }
    /**
     * Android: call the phone and ask it for the house. Retried when the relay
     * refuses the call or the app hangs up, all within the overall timeout. The
     * last such error is raised if every attempt fails.
     */
    async fetchByCalling(phoneId, userName, timeout, cancel) {
        const attempts = timing.configRetryDelays.length + 1;
        const deadline = Date.now() + timeout;
        let lastErr = null;
        this.configErrors = [];
        for (let attempt = 1; attempt <= attempts; attempt++) {
            const remaining = deadline - Date.now();
            if (remaining <= 0 || cancel.cancelled) {
                break;
            }
            this.log.debug(`Fetching house configuration, attempt ${attempt} of ${attempts}`);
            this.configRequestSent = false;
            let tunnelRef = {};
            try {
                return await withTimeout(this.fetchHouseConfigOnce(phoneId, userName, tunnelRef, cancel), remaining);
            }
            catch (err) {
                tunnelRef.tunnel?.close();
                if (err instanceof ConnectionRefused || err instanceof ConnectionClosed) {
                    lastErr = err;
                    this.configErrors.push(err.message);
                    this.log.debug(`Attempt ${attempt} failed: ${err.message}`);
                }
                else if (err instanceof TimeoutError) {
                    if (this.configRequestSent) {
                        // The app got the request and stayed silent
                        this.configErrors.push('No answer from the app');
                        this.log.debug(`Attempt ${attempt} failed: no answer from the app`);
                        throw new PeerSilent('The app did not answer the request');
                    }
                    throw lastErr ?? err;
                }
                else {
                    throw err;
                }
            }
            finally {
                tunnelRef = {};
            }
            if (attempt < attempts) {
                const delay = timing.configRetryDelays[attempt - 1];
                if (Date.now() + delay >= deadline) {
                    break;
                }
                await sleep(delay);
            }
        }
        throw lastErr ?? new TimeoutError('Timed out fetching the house configuration');
    }
    /** One attempt at fetching the house configuration. */
    async fetchHouseConfigOnce(phoneId, userName, ref, cancel) {
        // The phone does not present the key it paired with on this tunnel, so
        // it cannot be checked like a thermostat. The pairing itself was
        // verified with the OTP.
        const tunnel = await this.connectToPeer(phoneId, PROTOCOL_CONFIGURATION, DEFAULT_TIMEOUT, false);
        ref.tunnel = tunnel;
        cancel.tunnels.add(tunnel);
        try {
            if (cancel.cancelled) {
                throw new TimeoutError('Cancelled');
            }
            return await this.requestHouse(tunnel, userName, true);
        }
        finally {
            tunnel.close();
        }
    }
    /** Send the house request on a tunnel to the phone and read the answer. */
    async requestHouse(tunnel, userName, trackRequest = false) {
        {
            const request = {
                phoneName: userName,
                phonePublicKey: this.pk.toString('hex'),
                chunkedMessage: true,
            };
            const payload = Buffer.from(JSON.stringify(request));
            this.log.debug(`Requesting house configuration (${payload.length} bytes)`);
            tunnel.send(payload);
            if (trackRequest) {
                this.configRequestSent = true;
            }
            let data = Buffer.alloc(0);
            try {
                data = await tunnel.recv();
                this.log.debug(`Received ${data.length} bytes from the app`);
                let total = data.length;
                // Chunked mode: first packet starts with int 0 and the total length
                // (little-endian), so it cannot be mistaken for JSON.
                if (data.length > 8 && data.readUInt32LE(0) === 0) {
                    total = data.readUInt32LE(4);
                    if (total > MAX_HOUSE_CONFIG) {
                        throw new ProtocolError(`The app announced ${total} bytes of house configuration`);
                    }
                    data = data.subarray(8);
                    this.log.debug(`House configuration is ${total} bytes, chunked`);
                }
                while (data.length < total) {
                    const chunk = await tunnel.recv();
                    this.log.debug(`Received chunk of ${chunk.length} bytes`);
                    data = Buffer.concat([data, chunk]);
                }
                return JSON.parse(data.subarray(0, total).toString());
            }
            catch (err) {
                if (err instanceof ConnectionClosed) {
                    this.log.debug(`The app closed the connection after ${data.length} bytes`);
                }
                throw err;
            }
        }
    }
}
//# sourceMappingURL=grid.js.map