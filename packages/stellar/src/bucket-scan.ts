/**
 * Reads one history archive bucket (gzipped, record-marked XDR) as a stream.
 * A bucket's name is the SHA-256 of its uncompressed bytes, so the whole input is checked.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';

/** No ledger entry comes near this size. A longer record means a corrupt file. */
const MAX_RECORD = 16 * 1024 * 1024;

export async function* bucketRecords(path: string, expectedHash: string): AsyncGenerator<Buffer[]> {
  const hash = createHash('sha256');
  let pending: Buffer = Buffer.alloc(0);
  const input = createReadStream(path, { highWaterMark: 1 << 20 });
  const stream = createGunzip({ chunkSize: 1 << 20 });
  input.on('error', (e) => stream.destroy(e));
  for await (const chunk of input.pipe(stream) as AsyncIterable<Buffer>) {
    hash.update(chunk);
    const buf = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
    const out: Buffer[] = [];
    let pos = 0;
    while (buf.length - pos >= 4) {
      const mark = buf.readUInt32BE(pos);
      const length = mark & 0x7fffffff;
      if (mark >>> 31 !== 1 || length > MAX_RECORD) throw new Error(`corrupt record mark in ${path}`);
      if (buf.length - pos - 4 < length) break;
      out.push(buf.subarray(pos + 4, pos + 4 + length));
      pos += 4 + length;
    }
    pending = buf.subarray(pos);
    if (out.length > 0) yield out;
  }
  if (pending.length > 0) throw new Error(`truncated bucket ${path}`);
  if (hash.digest('hex') !== expectedHash) throw new Error(`bucket hash mismatch: ${path}`);
}

export const ENTRY = { contractData: 6, contractCode: 7, ttl: 9 } as const;
export const SCV_INSTANCE = 20;
export const SCV_EXECUTABLE_TAG = 22;

export interface RawRecord {
  dead: boolean;
  /** LedgerEntryType. */
  type: number;
  /** Offset of the entry body (live) or the key body (dead), after the type. */
  body: number;
  lastModified: number;
}

/** Reads the fixed prefix of a BucketEntry or HotArchiveBucketEntry. Returns null for metadata. */
export function readPrefix(rec: Buffer, hot: boolean): RawRecord | null {
  const kind = rec.readInt32BE(0);
  if (kind === -1) return null;
  // Live list: 0 live, 1 dead, 2 init. Hot archive: 0 archived, 1 restored (key only).
  if (kind === 1) return { dead: true, type: rec.readUInt32BE(4), body: 8, lastModified: 0 };
  if (kind === 0 || (kind === 2 && !hot)) {
    return { dead: false, type: rec.readUInt32BE(8), body: 12, lastModified: rec.readUInt32BE(4) };
  }
  throw new Error(`unknown bucket entry kind ${kind}`);
}

/** Returns the offset after an XDR ScVal, or -1 for a type that is not known here. Bounds errors throw. */
export function skipScVal(b: Buffer, at: number, depth = 0): number {
  if (depth > 100) return -1;
  const type = b.readUInt32BE(at);
  let o = at + 4;
  const sized = [4, 0, 8, 4, 4, 8, 8, 8, 8, 16, 16, 32, 32][type];
  if (sized !== undefined) return o + sized;
  switch (type) {
    case 13: // bytes, string, symbol
    case 14:
    case 15:
    case SCV_EXECUTABLE_TAG:
      return o + 4 + ((b.readUInt32BE(o) + 3) & ~3);
    case 16: // vec, map
    case 17: {
      if (b.readUInt32BE(o) === 0) return o + 4;
      const items = b.readUInt32BE(o + 4) * (type === 17 ? 2 : 1);
      o += 8;
      for (let i = 0; i < items; i++) {
        o = skipScVal(b, o, depth + 1);
        if (o < 0) return -1;
      }
      return o;
    }
    case 18: // address: account, contract, muxed account, claimable balance, liquidity pool
      return o + ([40, 36, 44, 40, 36][b.readUInt32BE(o)] ?? NaN);
    case SCV_INSTANCE:
      return o;
    case 21: // nonce key
      return o + 8;
    default:
      return -1;
  }
}

/** False only when a value cannot contain a curve point or be a contract address. */
export function mayMatter(b: Buffer, val: number, end: number): boolean {
  // The smallest value with a point is 64 bytes, after a type and a length.
  if (end - val >= 72) return true;
  return b.readUInt32BE(val) === 18 && b.readUInt32BE(val + 4) === 1;
}
