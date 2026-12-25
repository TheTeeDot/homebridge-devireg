/**
 * In-process fake of the SDG grid and a DEVIreg thermostat, for tests.
 *
 * Implements the server side of the handshake so the client is exercised end
 * to end over real sockets. Ported from devireg-ha's tests/fake_sdg.py. It
 * mirrors our reading of OpenSDG; it cannot prove compatibility with
 * Danfoss's servers.
 */

import { randomBytes } from 'node:crypto';
import net from 'node:net';

import { box, boxAfter, boxBefore, boxKeyPair, boxOpen, boxOpenAfter } from '../src/sdg/crypto.js';
import * as proto from '../src/sdg/proto.js';
import { FrameReader, PACKET_MAGIC, Tunnel } from '../src/sdg/tunnel.js';
import type { Server } from '../src/sdg/grid.js';

type KeyPair = { publicKey: Buffer; secretKey: Buffer };

function assert(condition: unknown, message = 'assertion failed'): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

/** Server side of one SDG connection. */
export class ServerTunnel {
  private nonce = 0n;
  private key: Buffer | null = null;
  readonly reader: FrameReader;
  clientPk: Buffer | null = null;
  hadCertificate: boolean | null = null;

  constructor(
    readonly socket: net.Socket,
    private readonly keypair: KeyPair,
  ) {
    this.reader = new FrameReader(socket);
  }

  frame(): Promise<Buffer> {
    return this.reader.read();
  }

  writeFrame(content: Buffer): void {
    const header = Buffer.alloc(2);
    header.writeUInt16BE(content.length);
    this.socket.write(Buffer.concat([header, content]));
  }

  writePacket(cmd: string, payload: Buffer): void {
    this.writeFrame(Buffer.concat([PACKET_MAGIC, Buffer.from(cmd), payload]));
  }

  async packet(expect: string): Promise<Buffer> {
    const frame = await this.frame();
    assert(frame.subarray(0, 4).equals(PACKET_MAGIC), 'bad magic');
    assert(frame.subarray(4, 8).toString() === expect, `expected ${expect}`);
    return frame.subarray(8);
  }

  private nextNonce(prefix: string): Buffer {
    this.nonce += 1n;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(this.nonce);
    return Buffer.concat([Buffer.from(prefix), counter]);
  }

  async handshake(): Promise<void> {
    await this.packet('TELL');
    this.writePacket('WELC', this.keypair.publicKey);

    const helo = await this.packet('HELO');
    const tempPk = helo.subarray(0, 32);
    const n = helo.subarray(32, 40);
    const hello = boxOpen(helo.subarray(40), Buffer.concat([Buffer.from('CurveCP-client-H'), n]), tempPk, this.keypair.secretKey);
    assert(hello && hello.equals(Buffer.alloc(64)), 'bad HELO');

    const short = boxKeyPair();
    const cookie = randomBytes(96);
    const n16 = randomBytes(16);
    this.writePacket(
      'COOK',
      Buffer.concat([
        n16,
        box(Buffer.concat([short.publicKey, cookie]), Buffer.concat([Buffer.from('CurveCPK'), n16]), tempPk, this.keypair.secretKey),
      ]),
    );

    const voch = await this.packet('VOCH');
    assert(voch.subarray(0, 96).equals(cookie), 'bad cookie');
    this.key = boxBefore(tempPk, short.secretKey);
    const outer = boxOpenAfter(voch.subarray(104), Buffer.concat([Buffer.from('CurveCP-client-I'), voch.subarray(96, 104)]), this.key);
    assert(outer, 'bad VOCH');
    this.clientPk = outer.subarray(0, 32);
    const inner = boxOpen(
      outer.subarray(48, 96),
      Buffer.concat([Buffer.from('CurveCPV'), outer.subarray(32, 48)]),
      this.clientPk,
      this.keypair.secretKey,
    );
    assert(inner && inner.equals(tempPk), 'bad vouch');
    this.hadCertificate = outer[96] === 1;

    const nonce = this.nextNonce('CurveCP-server-R');
    this.writePacket('REDY', Buffer.concat([nonce.subarray(16), boxAfter(Buffer.from([0]), nonce, this.key)]));
  }

  send(data: Buffer): void {
    assert(this.key);
    const nonce = this.nextNonce('CurveCP-server-M');
    const size = Buffer.alloc(2);
    size.writeUInt16BE(data.length);
    this.lastMessage = Buffer.concat([nonce.subarray(16), boxAfter(Buffer.concat([size, data]), nonce, this.key)]);
    this.writePacket('MESG', this.lastMessage);
  }

  /** The last encrypted message sent, for replaying it like an attacker on the path. */
  lastMessage: Buffer | null = null;

  replayLast(): void {
    assert(this.lastMessage);
    this.writePacket('MESG', this.lastMessage);
  }

  async recv(): Promise<Buffer> {
    assert(this.key);
    const payload = await this.packet('MESG');
    const plain = boxOpenAfter(payload.subarray(8), Buffer.concat([Buffer.from('CurveCP-client-M'), payload.subarray(0, 8)]), this.key);
    assert(plain, 'bad MESG');
    return plain.subarray(2, 2 + plain.readUInt16BE(0));
  }
}

/** Answers on the relay port as a DEVIreg Smart thermostat. */
export class FakeThermostat {
  readonly keypair = boxKeyPair();
  readonly received: Buffer[] = [];
  readonly tunnels: ServerTunnel[] = [];
  private waiters: (() => void)[] = [];

  constructor(readonly initial: Buffer) {}

  get peerId(): string {
    return this.keypair.publicKey.toString('hex');
  }

  /** Resolves once at least count messages have arrived. */
  async waitForMessages(count = 1, timeout = 5_000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (this.received.length < count) {
      if (Date.now() > deadline) {
        throw new Error(`Only ${this.received.length} of ${count} messages arrived`);
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  protected gotMessage(data: Buffer): void {
    this.received.push(data);
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach((w) => w());
  }

  async handle(socket: net.Socket): Promise<void> {
    const tunnel = new ServerTunnel(socket, this.keypair);
    this.tunnels.push(tunnel);
    const frame = await tunnel.frame();
    assert(frame[0] === 0, 'expected FORWARD_REMOTE');
    const fields = proto.decode(frame.subarray(1));
    assert(proto.bytesField(fields, 5).toString() === 'Mdg-NaCl/binary');
    tunnel.writeFrame(Buffer.from([1])); // FORWARD_HOLD, should be ignored
    tunnel.writeFrame(Buffer.concat([Buffer.from([2]), proto.encode([[1, proto.LENGTH, 'Mdg-NaCl/binary']])]));
    await tunnel.handshake();
    assert(tunnel.hadCertificate === false, 'peer tunnel sent a certificate');
    tunnel.send(Buffer.concat([Buffer.from([0]), this.initial])); // leading garbage byte quirk
    for (;;) {
      this.gotMessage(await tunnel.recv());
    }
  }

  /** Push data to every connected client. */
  push(data: Buffer): void {
    for (const tunnel of this.tunnels) {
      if (!tunnel.socket.destroyed) {
        tunnel.send(data);
      }
    }
  }
}

/**
 * A DEVIsmart app that reads the house request and then hangs up.
 *
 * With a house, it hangs up only on the first hangUps requests and then
 * answers with the house in chunked form.
 */
export class FakePhone extends FakeThermostat {
  constructor(
    readonly house: object | null = null,
    readonly hangUps = 0,
    /** Keep the tunnel open and never answer. */
    readonly silent = false,
  ) {
    super(Buffer.alloc(0));
  }

  override async handle(socket: net.Socket): Promise<void> {
    const tunnel = new ServerTunnel(socket, this.keypair);
    const frame = await tunnel.frame();
    assert(frame[0] === 0, 'expected FORWARD_REMOTE');
    tunnel.writeFrame(Buffer.concat([Buffer.from([2]), proto.encode([[1, proto.LENGTH, 'Mdg-NaCl/binary']])]));
    await tunnel.handshake();
    this.gotMessage(await tunnel.recv());
    if (this.silent) {
      return; // Leave the socket open
    }
    if (this.house !== null && this.received.length > this.hangUps) {
      const body = Buffer.from(JSON.stringify(this.house));
      const head = Buffer.alloc(8);
      head.writeUInt32LE(body.length, 4);
      tunnel.send(Buffer.concat([head, body.subarray(0, 10)]));
      tunnel.send(body.subarray(10));
    }
    socket.end();
  }
}

/**
 * The iOS DEVIsmart app: it hangs up when we call it, and instead calls us
 * back right after pairing (through the grid, which routes the call only if
 * we registered the phone as a pairing) and sends the house on that tunnel.
 */
export class FakeIosPhone extends FakePhone {
  /** REDY payload we got when calling back; the real app needs one byte. */
  readyPayload: Buffer | null = null;
  callbackRequests: Buffer[] = [];

  constructor(readonly iosHouse: object) {
    super(null);
  }

  /** Runs on the relay port for the call back: we are the caller here. */
  async handleCallback(socket: net.Socket): Promise<void> {
    const tunnel = new Tunnel(socket, this.keypair.publicKey, this.keypair.secretKey, false, 'client');
    const frame = await tunnel.readRawFrame();
    assert(frame[0] === 0, 'expected FORWARD_REMOTE');
    tunnel.writeRawFrame(Buffer.concat([Buffer.from([2]), proto.encode([[1, proto.LENGTH, 'Mdg-NaCl/binary']])]));
    await tunnel.handshake();
    this.readyPayload = tunnel.readyPayload;
    const request = await tunnel.recv();
    this.callbackRequests.push(request);
    const body = Buffer.from(JSON.stringify(this.iosHouse));
    const head = Buffer.alloc(8);
    head.writeUInt32LE(body.length, 4);
    tunnel.send(Buffer.concat([head, body.subarray(0, 10)]));
    tunnel.send(body.subarray(10));
    await new Promise((resolve) => setTimeout(resolve, 100));
    socket.end();
  }
}

/** A grid server that forwards CALL_REMOTE to one fake peer. */
export class FakeGrid {
  readonly keypair = boxKeyPair();
  readonly calls: proto.Fields[] = [];
  readonly callReplies: proto.Fields[] = [];
  pings = 0;
  /** Set false to stop answering pings, like a grid connection that died silently. */
  answerPings = true;
  refuseCalls = 0;
  /** When set, the phone calls the client back with this protocol on CALL_REMOTE. */
  callBackProtocol: string | null = null;
  private readonly sockets = new Set<net.Socket>();
  private grid!: net.Server;
  private relay!: net.Server;
  private callbackRelay: net.Server | null = null;
  relayPort = 0;
  /** Peer lists we registered with message 22. */
  readonly pairings: Buffer[][] = [];


  constructor(readonly peer: FakeThermostat) {}

  private listen(handler: (socket: net.Socket) => Promise<void>): Promise<net.Server> {
    return new Promise((resolve) => {
      const server = net.createServer((socket) => {
        this.sockets.add(socket);
        socket.on('close', () => this.sockets.delete(socket));
        socket.on('error', () => undefined);
        handler(socket).catch(() => socket.destroy());
      });
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
  }

  async start(): Promise<Server[]> {
    this.grid = await this.listen((socket) => this.handle(socket));
    this.relay = await this.listen((socket) => this.peer.handle(socket));
    this.relayPort = (this.relay.address() as net.AddressInfo).port;
    if (this.peer instanceof FakeIosPhone) {
      const phone = this.peer;
      this.callbackRelay = await this.listen((socket) => phone.handleCallback(socket));
    }
    return [['127.0.0.1', (this.grid.address() as net.AddressInfo).port]];
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) {
      socket.destroy();
    }
    const servers = [this.grid, this.relay, this.callbackRelay].filter((s): s is net.Server => s !== null);
    await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  }

  /** Drop every connection, like a network outage. */
  dropAll(): void {
    for (const socket of this.sockets) {
      socket.destroy();
    }
  }

  private async handle(socket: net.Socket): Promise<void> {
    const tunnel = new ServerTunnel(socket, this.keypair);
    await tunnel.handshake();
    assert(tunnel.hadCertificate === true, 'grid tunnel sent no certificate');
    for (;;) {
      const data = await tunnel.recv();
      const msgType = data[0];
      const fields = proto.decode(data.subarray(1));
      if (msgType === 1) {
        tunnel.send(data); // PROTOCOL_VERSION
      } else if (msgType === 4) {
        this.pings += 1;
        if (!this.answerPings) {
          continue;
        }
        tunnel.send(Buffer.concat([Buffer.from([5]), proto.encode([[1, proto.VARINT, fields.get(1) as number]])]));
      } else if (msgType === 13) {
        this.callReplies.push(fields);
      } else if (msgType === 22) {
        // Pairings: field 2 repeats, which our decoder collapses, so read them raw
        const peers = readRepeated(data.subarray(1), 2);
        this.pairings.push(peers);
        tunnel.send(Buffer.concat([Buffer.from([21]), proto.encode([[1, proto.VARINT, fields.get(1) as number]])]));
        if (this.callbackRelay && peers.some((p) => p.toString('hex') === this.peer.peerId)) {
          const server = proto.encode([
            [1, proto.LENGTH, '127.0.0.1'],
            [2, proto.VARINT, (this.callbackRelay.address() as net.AddressInfo).port],
          ]);
          const peer = proto.encode([
            [3, proto.LENGTH, this.peer.peerId],
            [4, proto.LENGTH, server],
            [5, proto.LENGTH, 'callback'],
          ]);
          const call = proto.encode([
            [1, proto.VARINT, 42],
            [2, proto.LENGTH, peer],
            [3, proto.LENGTH, 'dominion-configuration-1.0'],
          ]);
          tunnel.send(Buffer.concat([Buffer.from([12]), call]));
        }
      } else if (msgType === 10) {
        this.calls.push(fields);
        const requestId = fields.get(1) as number;
        if (this.callBackProtocol !== null) {
          const caller = proto.encode([[3, proto.LENGTH, this.peer.peerId]]);
          const call = proto.encode([
            [1, proto.VARINT, 7],
            [2, proto.LENGTH, caller],
            [3, proto.LENGTH, this.callBackProtocol],
          ]);
          tunnel.send(Buffer.concat([Buffer.from([12]), call]));
        }
        if (this.calls.length <= this.refuseCalls) {
          tunnel.send(Buffer.concat([Buffer.from([11]), proto.encode([[1, proto.VARINT, requestId], [2, proto.VARINT, 1]])]));
          continue;
        }
        const server = proto.encode([
          [1, proto.LENGTH, '127.0.0.1'],
          [2, proto.VARINT, this.relayPort],
        ]);
        const peer = proto.encode([
          [3, proto.LENGTH, proto.bytesField(fields, 2)],
          [4, proto.LENGTH, server],
          [5, proto.LENGTH, 'tunnel'],
        ]);
        tunnel.send(
          Buffer.concat([
            Buffer.from([11]),
            proto.encode([
              [1, proto.VARINT, requestId],
              [2, proto.VARINT, 0],
              [3, proto.LENGTH, peer],
            ]),
          ]),
        );
      }
    }
  }
}

/** All values of a repeated length-delimited field. */
function readRepeated(data: Buffer, field: number): Buffer[] {
  const out: Buffer[] = [];
  let pos = 0;
  const varint = () => {
    let result = 0;
    let scale = 1;
    for (;;) {
      const byte = data[pos++];
      result += (byte & 0x7f) * scale;
      if (!(byte & 0x80)) {
        return result;
      }
      scale *= 128;
    }
  };
  while (pos < data.length) {
    const key = varint();
    const wire = key & 7;
    if (wire === 0) {
      varint();
    } else if (wire === 2) {
      const length = varint();
      if (key >> 3 === field) {
        out.push(data.subarray(pos, pos + length));
      }
      pos += length;
    } else {
      throw new Error(`wire type ${wire}`);
    }
  }
  return out;
}

/** An incoming dominion packet (no read/write prefix byte). */
export function packet(code: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(4);
  const msgClass = code >= 29328 && code < 29377 ? 7 : code >= 29298 && code < 29328 ? 6 : code >= 29232 && code < 29298 ? 5 : code >= 29377 ? 8 : 0;
  head.writeUInt8(msgClass, 0);
  head.writeUInt16LE(code, 1);
  head.writeUInt8(payload.length, 3);
  return Buffer.concat([head, payload]);
}

export function int16(value: number): Buffer {
  const buf = Buffer.alloc(2);
  buf.writeInt16LE(value);
  return buf;
}

export function uint32(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(value);
  return buf;
}
