/**
 * NaCl primitives used by SDG, on top of TweetNaCl.
 *
 * Buffers in, Buffers out, mirroring the libsodium calls the protocol was
 * written against.
 */

import { randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';

// TweetNaCl ships crypto_stream_xor but leaves it out of its typings
const lowlevel = (nacl as unknown as {
  lowlevel: {
    crypto_stream_xor(c: Uint8Array, cpos: number, m: Uint8Array, mpos: number, b: number, n: Uint8Array, k: Uint8Array): number;
  };
}).lowlevel;

const u8 = (b: Uint8Array): Uint8Array => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
const buf = (b: Uint8Array): Buffer => Buffer.from(b.buffer, b.byteOffset, b.byteLength);

export function randomKey(): Buffer {
  return randomBytes(32);
}

export function scalarMult(n: Uint8Array, p: Uint8Array): Buffer {
  return buf(nacl.scalarMult(u8(n), u8(p)));
}

export function scalarMultBase(n: Uint8Array): Buffer {
  return buf(nacl.scalarMult.base(u8(n)));
}

export function boxKeyPair(): { publicKey: Buffer; secretKey: Buffer } {
  const pair = nacl.box.keyPair();
  return { publicKey: buf(pair.publicKey), secretKey: buf(pair.secretKey) };
}

/** crypto_box: MAC followed by ciphertext. */
export function box(message: Uint8Array, nonce: Uint8Array, theirPublic: Uint8Array, mySecret: Uint8Array): Buffer {
  return buf(nacl.box(u8(message), u8(nonce), u8(theirPublic), u8(mySecret)));
}

/** crypto_box_open; returns null when the box does not verify. */
export function boxOpen(
  ciphertext: Uint8Array,
  nonce: Uint8Array,
  theirPublic: Uint8Array,
  mySecret: Uint8Array,
): Buffer | null {
  const plain = nacl.box.open(u8(ciphertext), u8(nonce), u8(theirPublic), u8(mySecret));
  return plain ? buf(plain) : null;
}

export function boxBefore(theirPublic: Uint8Array, mySecret: Uint8Array): Buffer {
  return buf(nacl.box.before(u8(theirPublic), u8(mySecret)));
}

export function boxAfter(message: Uint8Array, nonce: Uint8Array, key: Uint8Array): Buffer {
  return buf(nacl.box.after(u8(message), u8(nonce), u8(key)));
}

/** crypto_box_open_afternm; returns null when the box does not verify. */
export function boxOpenAfter(ciphertext: Uint8Array, nonce: Uint8Array, key: Uint8Array): Buffer | null {
  const plain = nacl.box.open.after(u8(ciphertext), u8(nonce), u8(key));
  return plain ? buf(plain) : null;
}

/** Equivalent of libsodium crypto_stream_xor (XSalsa20). */
export function xsalsa20Xor(message: Uint8Array, nonce: Uint8Array, key: Uint8Array): Buffer {
  if (nonce.length !== 24 || key.length !== 32) {
    throw new RangeError('XSalsa20 needs a 24-byte nonce and a 32-byte key');
  }
  const out = new Uint8Array(message.length);
  lowlevel.crypto_stream_xor(out, 0, u8(message), 0, message.length, u8(nonce), u8(key));
  return buf(out);
}

export function sha512(...parts: Uint8Array[]): Buffer {
  return buf(nacl.hash(u8(Buffer.concat(parts))));
}
