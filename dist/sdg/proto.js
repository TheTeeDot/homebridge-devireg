/**
 * Minimal protobuf (proto2) wire format encoder and decoder.
 *
 * The grid control messages are small and flat, so a full protobuf runtime is
 * not needed. Field numbers follow OpenSDG's control_protocol.proto.
 */
export const VARINT = 0;
export const FIXED64 = 1;
export const LENGTH = 2;
export const FIXED32 = 5;
function varint(value) {
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new RangeError(`Cannot encode ${value} as a varint`);
    }
    const out = [];
    for (;;) {
        const byte = value % 128;
        value = Math.floor(value / 128);
        if (value) {
            out.push(byte | 0x80);
        }
        else {
            out.push(byte);
            return Buffer.from(out);
        }
    }
}
/** Encode [fieldNumber, wireType, value] triples. */
export function encode(fields) {
    const parts = [];
    for (const [number, wireType, value] of fields) {
        parts.push(varint(number * 8 + wireType));
        if (wireType === VARINT) {
            parts.push(varint(value));
        }
        else if (wireType === FIXED32) {
            const buf = Buffer.alloc(4);
            buf.writeUInt32LE(value >>> 0);
            parts.push(buf);
        }
        else if (wireType === LENGTH) {
            const bytes = typeof value === 'string' ? Buffer.from(value) : Buffer.from(value);
            parts.push(varint(bytes.length), bytes);
        }
        else {
            throw new Error(`Unsupported wire type ${wireType}`);
        }
    }
    return Buffer.concat(parts);
}
/** Decode a message into fieldNumber -> value; repeated fields keep the last. */
export function decode(data) {
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const fields = new Map();
    let pos = 0;
    const readVarint = () => {
        let result = 0;
        let scale = 1;
        for (;;) {
            if (pos >= buf.length) {
                throw new RangeError('Truncated varint');
            }
            const byte = buf[pos++];
            result += (byte & 0x7f) * scale;
            if (!(byte & 0x80)) {
                return result;
            }
            scale *= 128;
        }
    };
    while (pos < buf.length) {
        const key = readVarint();
        const number = Math.floor(key / 8);
        const wireType = key % 8;
        if (wireType === VARINT) {
            fields.set(number, readVarint());
        }
        else if (wireType === FIXED32) {
            if (pos + 4 > buf.length) {
                throw new RangeError('Truncated field');
            }
            fields.set(number, buf.readUInt32LE(pos));
            pos += 4;
        }
        else if (wireType === FIXED64) {
            if (pos + 8 > buf.length) {
                throw new RangeError('Truncated field');
            }
            fields.set(number, Number(buf.readBigUInt64LE(pos)));
            pos += 8;
        }
        else if (wireType === LENGTH) {
            const length = readVarint();
            if (pos + length > buf.length) {
                throw new RangeError('Truncated field');
            }
            fields.set(number, Buffer.from(buf.subarray(pos, pos + length)));
            pos += length;
        }
        else {
            throw new RangeError(`Unsupported wire type ${wireType}`);
        }
    }
    return fields;
}
/** Read a length-delimited field, or an empty buffer when missing. */
export function bytesField(fields, number) {
    const value = fields.get(number);
    return Buffer.isBuffer(value) ? value : Buffer.alloc(0);
}
/** Read a numeric field, or undefined when missing. */
export function numberField(fields, number) {
    const value = fields.get(number);
    return typeof value === 'number' ? value : undefined;
}
//# sourceMappingURL=proto.js.map