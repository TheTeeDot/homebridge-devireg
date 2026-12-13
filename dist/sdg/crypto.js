/**
 * NaCl primitives used by SDG, on top of TweetNaCl.
 *
 * Buffers in, Buffers out, mirroring the libsodium calls the protocol was
 * written against.
 */
import { randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';
// TweetNaCl ships crypto_stream_xor but leaves it out of its typings
const lowlevel = nacl.lowlevel;
const u8 = (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
const buf = (b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength);
export function randomKey() {
    return randomBytes(32);
}
export function scalarMult(n, p) {
    return buf(nacl.scalarMult(u8(n), u8(p)));
}
export function scalarMultBase(n) {
    return buf(nacl.scalarMult.base(u8(n)));
}
export function boxKeyPair() {
    const pair = nacl.box.keyPair();
    return { publicKey: buf(pair.publicKey), secretKey: buf(pair.secretKey) };
}
/** crypto_box: MAC followed by ciphertext. */
export function box(message, nonce, theirPublic, mySecret) {
    return buf(nacl.box(u8(message), u8(nonce), u8(theirPublic), u8(mySecret)));
}
/** crypto_box_open; returns null when the box does not verify. */
export function boxOpen(ciphertext, nonce, theirPublic, mySecret) {
    const plain = nacl.box.open(u8(ciphertext), u8(nonce), u8(theirPublic), u8(mySecret));
    return plain ? buf(plain) : null;
}
export function boxBefore(theirPublic, mySecret) {
    return buf(nacl.box.before(u8(theirPublic), u8(mySecret)));
}
export function boxAfter(message, nonce, key) {
    return buf(nacl.box.after(u8(message), u8(nonce), u8(key)));
}
/** crypto_box_open_afternm; returns null when the box does not verify. */
export function boxOpenAfter(ciphertext, nonce, key) {
    const plain = nacl.box.open.after(u8(ciphertext), u8(nonce), u8(key));
    return plain ? buf(plain) : null;
}
/** Equivalent of libsodium crypto_stream_xor (XSalsa20). */
export function xsalsa20Xor(message, nonce, key) {
    if (nonce.length !== 24 || key.length !== 32) {
        throw new RangeError('XSalsa20 needs a 24-byte nonce and a 32-byte key');
    }
    const out = new Uint8Array(message.length);
    lowlevel.crypto_stream_xor(out, 0, u8(message), 0, message.length, u8(nonce), u8(key));
    return buf(out);
}
export function sha512(...parts) {
    return buf(nacl.hash(u8(Buffer.concat(parts))));
}
//# sourceMappingURL=crypto.js.map