/**
 * SDG encrypted tunnel: framing plus the CurveCP-style handshake.
 *
 * Every frame on the wire is a 2-byte big-endian length followed by content.
 * Encrypted packets start with a magic value and a 4-byte command; the
 * unencrypted forwarding messages used to open a peer tunnel start with a
 * one-byte message type followed by protobuf.
 */
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { box, boxAfter, boxBefore, boxKeyPair, boxOpen, boxOpenAfter } from './crypto.js';
import { ConnectionClosed, PeerTimeout, ProtocolError, SDGError } from './errors.js';
import * as proto from './proto.js';
import { withTimeout } from './util.js';
export const PACKET_MAGIC = Buffer.from([0xf0, 0x9f, 0x90, 0x9f]);
const CMD_TELL = 'TELL';
const CMD_WELC = 'WELC';
const CMD_HELO = 'HELO';
const CMD_COOK = 'COOK';
const CMD_VOCH = 'VOCH';
const CMD_REDY = 'REDY';
const CMD_MESG = 'MESG';
// Unencrypted forwarding messages
const MSG_FORWARD_REMOTE = 0;
const MSG_FORWARD_HOLD = 1;
const MSG_FORWARD_REPLY = 2;
const MSG_FORWARD_ERROR = 3;
const FORWARD_REMOTE_MAGIC = 0xf09d8c95;
export const FORWARD_REMOTE_SIGNATURE = 'Mdg-NaCl/binary';
const FORWARD_PEER_TIMEOUT = 4;
export const PROTOCOL_VERSION_MAJOR = 1;
export const PROTOCOL_VERSION_MINOR = 0;
// Empty license key appended to VOCH when talking to the grid itself,
// replicating the original library: length-prefixed "certificate\0" + 128 zeros.
const GRID_CERTIFICATE = Buffer.concat([
    Buffer.from([1, 11]),
    Buffer.from('certificate\0'),
    Buffer.from([128]),
    Buffer.alloc(128),
]);
export const DEFAULT_TIMEOUT = 15_000;
/**
 * How many received nonces a tunnel remembers to spot a replayed message. A
 * correct peer never repeats a nonce, so a repeat can only be a replay by
 * someone on the path (the relay, or a man in the middle).
 */
const REPLAY_WINDOW = 4096;
/** Splits a TCP stream into length-prefixed frames. */
export class FrameReader {
    buffer = Buffer.alloc(0);
    frames = [];
    waiter = null;
    error = null;
    constructor(socket) {
        socket.on('data', (chunk) => this.push(chunk));
        socket.on('close', () => this.fail(new ConnectionClosed('Peer closed the connection')));
        socket.on('error', (err) => this.fail(new ConnectionClosed(`Connection error: ${err.message}`)));
    }
    push(chunk) {
        this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
        while (this.buffer.length >= 2) {
            const size = this.buffer.readUInt16BE(0);
            if (this.buffer.length < 2 + size) {
                break;
            }
            const frame = Buffer.from(this.buffer.subarray(2, 2 + size));
            this.buffer = this.buffer.subarray(2 + size);
            if (this.waiter) {
                const { resolve } = this.waiter;
                this.waiter = null;
                resolve(frame);
            }
            else {
                this.frames.push(frame);
            }
        }
    }
    fail(err) {
        if (this.error) {
            return;
        }
        this.error = err;
        if (this.waiter) {
            const { reject } = this.waiter;
            this.waiter = null;
            reject(err);
        }
    }
    read() {
        const frame = this.frames.shift();
        if (frame) {
            return Promise.resolve(frame);
        }
        if (this.error) {
            return Promise.reject(this.error);
        }
        if (this.waiter) {
            return Promise.reject(new SDGError('Concurrent reads are not supported'));
        }
        return new Promise((resolve, reject) => {
            this.waiter = { resolve, reject };
        });
    }
}
function connect(host, port, timeout) {
    return new Promise((resolve, reject) => {
        const socket = net.connect({ host, port });
        const timer = setTimeout(() => {
            socket.destroy();
            reject(new SDGError(`Timed out connecting to ${host}:${port}`));
        }, timeout);
        socket.once('connect', () => {
            clearTimeout(timer);
            socket.setNoDelay(true);
            // Lets the OS notice a connection that died without a FIN
            socket.setKeepAlive(true, 30_000);
            resolve(socket);
        });
        socket.once('error', (err) => {
            clearTimeout(timer);
            reject(new SDGError(`Cannot connect to ${host}:${port}: ${err.message}`));
        });
    });
}
/**
 * One encrypted connection: to the grid, to a peer we call through a relay,
 * or from a peer that called us (the server role).
 */
export class Tunnel {
    socket;
    publicKey;
    secretKey;
    grid;
    role;
    nonce = 0n;
    key = null;
    /** Nonces of recent messages received, oldest first in insertion order. */
    seenNonces = new Set();
    reader;
    /** The other side's long-term public key (its peer ID). */
    remoteKey = Buffer.alloc(32);
    sessionKey = Buffer.alloc(32);
    constructor(socket, publicKey, secretKey, grid, role = 'client') {
        this.socket = socket;
        this.publicKey = publicKey;
        this.secretKey = secretKey;
        this.grid = grid;
        this.role = role;
        this.reader = new FrameReader(socket);
    }
    get sendPrefix() {
        return this.role === 'client' ? 'CurveCP-client-M' : 'CurveCP-server-M';
    }
    get recvPrefix() {
        return this.role === 'client' ? 'CurveCP-server-M' : 'CurveCP-client-M';
    }
    /**
     * Answer a call another peer made to us: join the relay's tunnel and run
     * the server side of the handshake. Needed for the iOS DEVIsmart app,
     * which calls back to send the house after pairing.
     */
    static async accept(host, port, publicKey, secretKey, tunnelId, timeout = DEFAULT_TIMEOUT) {
        const socket = await connect(host, port, timeout);
        const tunnel = new Tunnel(socket, publicKey, secretKey, false, 'server');
        try {
            await withTimeout((async () => {
                await tunnel.forward(tunnelId);
                await tunnel.serverHandshake();
            })(), timeout, `Answering the call through ${host}:${port} timed out`);
        }
        catch (err) {
            tunnel.close();
            throw err;
        }
        return tunnel;
    }
    /** Connect, optionally request forwarding, and run the handshake. */
    static async open(host, port, publicKey, secretKey, { grid, tunnelId, timeout = DEFAULT_TIMEOUT }) {
        const socket = await connect(host, port, timeout);
        const tunnel = new Tunnel(socket, publicKey, secretKey, grid);
        try {
            await withTimeout((async () => {
                if (tunnelId !== undefined) {
                    await tunnel.forward(tunnelId);
                }
                await tunnel.handshake();
            })(), timeout, `Handshake with ${host}:${port} timed out`);
        }
        catch (err) {
            tunnel.close();
            throw err;
        }
        return tunnel;
    }
    // Framing
    writeFrame(content) {
        const header = Buffer.alloc(2);
        header.writeUInt16BE(content.length);
        this.socket.write(Buffer.concat([header, content]));
    }
    writePacket(command, payload) {
        this.writeFrame(Buffer.concat([PACKET_MAGIC, Buffer.from(command, 'ascii'), payload]));
    }
    async readPacket() {
        const frame = await this.reader.read();
        if (frame.length < 8 || !frame.subarray(0, 4).equals(PACKET_MAGIC)) {
            throw new ProtocolError(`Invalid packet: ${frame.subarray(0, 16).toString('hex')}`);
        }
        return [frame.subarray(4, 8).toString('latin1'), frame.subarray(8)];
    }
    async expect(command) {
        const [received, payload] = await this.readPacket();
        if (received !== command) {
            throw new ProtocolError(`Expected ${command}, got ${JSON.stringify(received)}`);
        }
        return payload;
    }
    nextNonce(prefix) {
        const counter = Buffer.alloc(8);
        counter.writeBigUInt64BE(this.nonce++);
        return Buffer.concat([Buffer.from(prefix, 'ascii'), counter]);
    }
    // Connection setup
    /** Ask the relay to connect us to the peer, sent before encryption starts. */
    async forward(tunnelId) {
        const request = proto.encode([
            [1, proto.FIXED32, FORWARD_REMOTE_MAGIC],
            [2, proto.VARINT, PROTOCOL_VERSION_MAJOR],
            [3, proto.VARINT, PROTOCOL_VERSION_MINOR],
            [4, proto.LENGTH, tunnelId],
            [5, proto.LENGTH, FORWARD_REMOTE_SIGNATURE],
        ]);
        this.writeFrame(Buffer.concat([Buffer.from([MSG_FORWARD_REMOTE]), request]));
        for (;;) {
            const frame = await this.reader.read();
            if (!frame.length) {
                continue;
            }
            const msgType = frame[0];
            const body = frame.subarray(1);
            if (msgType === MSG_FORWARD_HOLD) {
                // Sometimes sent before the reply; meaning unknown, ignored.
                continue;
            }
            if (msgType === MSG_FORWARD_REPLY) {
                const signature = proto.bytesField(proto.decode(body), 1).toString();
                if (signature !== FORWARD_REMOTE_SIGNATURE) {
                    throw new ProtocolError(`Wrong forwarding signature ${signature}`);
                }
                return;
            }
            if (msgType === MSG_FORWARD_ERROR) {
                const code = proto.numberField(proto.decode(body), 1);
                if (code === FORWARD_PEER_TIMEOUT) {
                    throw new PeerTimeout('Peer did not answer (offline or too many connections)');
                }
                throw new SDGError(`Forwarding failed with code ${code}`);
            }
            throw new ProtocolError(`Unexpected forwarding message ${msgType}`);
        }
    }
    /** Payload of the REDY packet, as the peer sent it (tests check it). */
    readyPayload = Buffer.alloc(0);
    /** Read one unencrypted frame; for tests that play the relay. */
    readRawFrame() {
        return this.reader.read();
    }
    /** Write one unencrypted frame; for tests that play the relay. */
    writeRawFrame(content) {
        this.writeFrame(content);
    }
    /** Run the client side of the handshake on a connected socket; exposed for tests. */
    async handshake() {
        this.writePacket(CMD_TELL, Buffer.alloc(0));
        const welc = await this.expect(CMD_WELC);
        this.remoteKey = Buffer.from(welc.subarray(0, 32));
        const temp = boxKeyPair();
        let nonce = this.nextNonce('CurveCP-client-H');
        const hello = box(Buffer.alloc(64), nonce, this.remoteKey, temp.secretKey);
        this.writePacket(CMD_HELO, Buffer.concat([temp.publicKey, nonce.subarray(16), hello]));
        const cook = await this.expect(CMD_COOK);
        const plain = boxOpen(cook.subarray(16), Buffer.concat([Buffer.from('CurveCPK'), cook.subarray(0, 16)]), this.remoteKey, temp.secretKey);
        if (!plain || plain.length < 128) {
            throw new ProtocolError('Cannot decrypt COOK');
        }
        const serverShortKey = plain.subarray(0, 32);
        const cookie = plain.subarray(32, 128);
        this.key = boxBefore(serverShortKey, temp.secretKey);
        this.sessionKey = this.key;
        const vouchNonce = Buffer.concat([Buffer.from('CurveCPV'), randomBytes(16)]);
        const inner = box(temp.publicKey, vouchNonce, this.remoteKey, this.secretKey);
        const outer = Buffer.concat([
            this.publicKey,
            vouchNonce.subarray(8),
            inner,
            this.grid ? GRID_CERTIFICATE : Buffer.from([0]),
        ]);
        nonce = this.nextNonce('CurveCP-client-I');
        const sealed = boxAfter(outer, nonce, this.key);
        this.writePacket(CMD_VOCH, Buffer.concat([cookie, nonce.subarray(16), sealed]));
        const redy = await this.expect(CMD_REDY);
        // The payload carries the peer's license certificate, which we ignore.
        this.readyPayload = this.decrypt(redy, 'CurveCP-server-R');
    }
    /** The callee's side of the handshake: answer TELL, HELO and VOCH. */
    async serverHandshake() {
        let [command, payload] = await this.readPacket();
        if (command === CMD_TELL) {
            this.writePacket(CMD_WELC, this.publicKey);
            [command, payload] = await this.readPacket();
        }
        // HELO: the caller's short-term key, a nonce and a box of zeros
        if (command !== CMD_HELO || payload.length < 32 + 8 + 80) {
            throw new ProtocolError(`Expected HELO, got ${JSON.stringify(command)}`);
        }
        const callerShortKey = Buffer.from(payload.subarray(0, 32));
        const hello = boxOpen(payload.subarray(40, 120), Buffer.concat([Buffer.from('CurveCP-client-H'), payload.subarray(32, 40)]), callerShortKey, this.secretKey);
        if (!hello) {
            throw new ProtocolError('Cannot decrypt HELO');
        }
        // COOK: our short-term key and a cookie
        const short = boxKeyPair();
        const cookie = randomBytes(96);
        const cookNonce = randomBytes(16);
        const cook = box(Buffer.concat([short.publicKey, cookie]), Buffer.concat([Buffer.from('CurveCPK'), cookNonce]), callerShortKey, this.secretKey);
        this.writePacket(CMD_COOK, Buffer.concat([cookNonce, cook]));
        // VOCH: the cookie, then the caller's long-term key vouching for its short-term key
        const voch = await this.expect(CMD_VOCH);
        if (voch.length < 96 + 8 + 16 + 32 + 16 + 48 || !voch.subarray(0, 96).equals(cookie)) {
            throw new ProtocolError('Bad VOCH');
        }
        this.key = boxBefore(callerShortKey, short.secretKey);
        this.sessionKey = this.key;
        const outer = boxOpenAfter(voch.subarray(104), Buffer.concat([Buffer.from('CurveCP-client-I'), voch.subarray(96, 104)]), this.key);
        if (!outer || outer.length < 96) {
            throw new ProtocolError('Cannot decrypt VOCH');
        }
        const callerKey = Buffer.from(outer.subarray(0, 32));
        const vouched = boxOpen(outer.subarray(48, 96), Buffer.concat([Buffer.from('CurveCPV'), outer.subarray(32, 48)]), callerKey, this.secretKey);
        if (!vouched || !vouched.equals(callerShortKey)) {
            throw new ProtocolError('VOCH does not vouch for the HELO key');
        }
        this.remoteKey = callerKey;
        // REDY must carry one zero byte: the iOS app drops the call when it is empty
        const nonce = this.nextNonce('CurveCP-server-R');
        this.writePacket(CMD_REDY, Buffer.concat([nonce.subarray(16), boxAfter(Buffer.from([0]), nonce, this.key)]));
    }
    decrypt(payload, prefix) {
        if (!this.key) {
            throw new SDGError('Tunnel is not ready');
        }
        const nonce = Buffer.concat([Buffer.from(prefix, 'ascii'), payload.subarray(0, 8)]);
        const plain = boxOpenAfter(payload.subarray(8), nonce, this.key);
        if (!plain) {
            throw new ProtocolError('Decryption failed');
        }
        return plain;
    }
    // Data
    /** Send one encrypted message. */
    send(data) {
        if (!this.key) {
            throw new SDGError('Tunnel is not ready');
        }
        if (this.closed) {
            throw new ConnectionClosed('Tunnel is closed');
        }
        const nonce = this.nextNonce(this.sendPrefix);
        const size = Buffer.alloc(2);
        size.writeUInt16BE(data.length);
        const sealed = boxAfter(Buffer.concat([size, data]), nonce, this.key);
        this.writePacket(CMD_MESG, Buffer.concat([nonce.subarray(16), sealed]));
    }
    /** Receive the next encrypted message. */
    async recv() {
        for (;;) {
            const [command, payload] = await this.readPacket();
            if (command === CMD_MESG) {
                const plain = this.decrypt(payload, this.recvPrefix);
                // Checked after decrypting, so only an authentic message counts
                const nonce = payload.subarray(0, 8).toString('hex');
                if (this.seenNonces.has(nonce)) {
                    throw new ProtocolError('Replayed message');
                }
                this.seenNonces.add(nonce);
                if (this.seenNonces.size > REPLAY_WINDOW) {
                    this.seenNonces.delete(this.seenNonces.values().next().value);
                }
                const size = plain.readUInt16BE(0);
                return plain.subarray(2, 2 + size);
            }
            // Anything else is not for us; ignore it
        }
    }
    close() {
        this.socket.destroy();
    }
    get closed() {
        return this.socket.destroyed;
    }
}
//# sourceMappingURL=tunnel.js.map