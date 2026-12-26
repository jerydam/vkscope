import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import * as fc from 'fast-check';
import { xdr } from '@stellar/stellar-sdk';
import { afterAll, describe, expect, it } from 'vitest';
import { bucketRecords, mayMatter, readPrefix, skipScVal } from '../src/bucket-scan.js';
import { newest, newestData, type BucketResult } from '../src/archive.js';

const dir = mkdtempSync(join(tmpdir(), 'vkscope-'));
afterAll(() => rmSync(dir, { recursive: true }));

const scval: fc.Arbitrary<xdr.ScVal> = fc.letrec<{ v: xdr.ScVal }>((tie) => ({
  v: fc.oneof(
    { maxDepth: 3 },
    fc.boolean().map((b) => xdr.ScVal.scvBool(b)),
    fc.constant(xdr.ScVal.scvVoid()),
    fc.stringMatching(/^[a-z]{0,20}$/).map((s) => xdr.ScVal.scvExecutableTag(s)),
    fc.nat().map((n) => xdr.ScVal.scvU32(n)),
    fc.bigInt(0n, 2n ** 64n - 1n).map((n) => xdr.ScVal.scvU64(n)),
    fc.uint8Array({ maxLength: 130 }).map((b) => xdr.ScVal.scvBytes(b)),
    fc.stringMatching(/^[a-zA-Z0-9_]{0,32}$/).map((s) => xdr.ScVal.scvSymbol(s)),
    fc
      .uint8Array({ minLength: 32, maxLength: 32 })
      .map((b) => xdr.ScVal.scvAddress(xdr.ScAddress.scAddressTypeContract(new xdr.ContractId(b)))),
    fc
      .uint8Array({ minLength: 32, maxLength: 32 })
      .map((b) => xdr.ScVal.scvAddress(xdr.ScAddress.scAddressTypeAccount(xdr.PublicKey.publicKeyTypeEd25519(b)))),
    fc.array(tie('v'), { maxLength: 4 }).map((v) => xdr.ScVal.scvVec(v)),
    fc
      .array(fc.tuple(tie('v'), tie('v')), { maxLength: 3 })
      .map((m) => xdr.ScVal.scvMap(m.map(([key, val]) => new xdr.ScMapEntry({ key, val })))),
  ),
})).v;

describe('skipScVal', () => {
  it('agrees with the SDK on where a value ends', () => {
    fc.assert(
      fc.property(scval, fc.uint8Array({ maxLength: 20 }), (v, after) => {
        const b = Buffer.from(v.toXdr());
        expect(skipScVal(Buffer.concat([Buffer.alloc(7), b, after]), 7)).toBe(7 + b.length);
      }),
      { numRuns: 1000 },
    );
  });
  it('keeps every value that holds a point or is a contract address', () => {
    const matters = (v: xdr.ScVal) => {
      const b = Buffer.from(v.toXdr());
      return mayMatter(b, 0, b.length);
    };
    expect(matters(xdr.ScVal.scvBytes(new Uint8Array(64)))).toBe(true);
    expect(matters(xdr.ScVal.scvVec([xdr.ScVal.scvBytes(new Uint8Array(64))]))).toBe(true);
    expect(
      matters(xdr.ScVal.scvAddress(xdr.ScAddress.scAddressTypeContract(new xdr.ContractId(new Uint8Array(32))))),
    ).toBe(true);
    expect(matters(xdr.ScVal.scvBytes(new Uint8Array(32)))).toBe(false);
  });
});

describe('newest', () => {
  const run = (live: [string, string][][], hot: [string, string][][]) =>
    Object.fromEntries([...newest(live, hot, (t) => t[0], (t) => t[1] === '')].map(([k, v]) => [k, `${v.value[1]}${v.evicted ? ' evicted' : ''}`])); // prettier-ignore
  it('takes the newest record, and the hot archive only for entries that left the live list', () => {
    expect(run([[['a', '2']], [['a', '1'], ['b', '1']]], [])).toEqual({ a: '2', b: '1' }); // prettier-ignore
    expect(run([[['a', '']], [['a', '1']]], [])).toEqual({});
    expect(run([[['a', '']]], [[['a', '1']]])).toEqual({ a: '1 evicted' });
    expect(run([[['a', '3']]], [[['a', '1']]])).toEqual({ a: '3' });
    expect(run([], [[['a', '']], [['a', '1']]])).toEqual({});
  });
});

describe('newestData', () => {
  const id = (c: string) => c.repeat(64);
  const bucket = (data: [string, string][], others: string[] = []): BucketResult => ({
    code: [], instances: [], tags: [], ttl: [], records: 0, data, others: Uint8Array.from(Buffer.from(others.join(''), 'hex')),
  }); // prettier-ignore
  it('lets a newer removal or replacement hide an older value', () => {
    expect(newestData([bucket([], [id('a')]), bucket([[id('a'), 'old'], [id('b'), 'kept']])], [])).toEqual(['kept']); // prettier-ignore
    expect(newestData([bucket([[id('a'), 'new']]), bucket([[id('a'), 'old']])], [])).toEqual(['new']);
  });
  it('finds evicted entries', () => {
    expect(newestData([bucket([], [id('a')])], [bucket([[id('a'), 'evicted']])])).toEqual(['evicted']);
    expect(newestData([], [bucket([], [id('a')]), bucket([[id('a'), 'restored']])])).toEqual([]);
  });
});

describe('bucketRecords', () => {
  const write = (raw: Buffer) => {
    const hash = createHash('sha256').update(raw).digest('hex');
    const path = join(dir, `${hash}.xdr.gz`);
    writeFileSync(path, gzipSync(raw));
    return { path, hash };
  };
  const frame = (b: Buffer) => {
    const mark = Buffer.alloc(4);
    mark.writeUInt32BE((0x80000000 | b.length) >>> 0);
    return Buffer.concat([mark, b]);
  };
  const read = async (f: { path: string; hash: string }) => {
    const out: string[] = [];
    for await (const batch of bucketRecords(f.path, f.hash)) out.push(...batch.map((r) => r.toString()));
    return out;
  };
  it('splits records and checks the file hash', async () => {
    const f = write(Buffer.concat(['one', 'three', 'x'.repeat(100_000)].map((s) => frame(Buffer.from(s)))));
    expect((await read(f)).map((s) => s.length)).toEqual([3, 5, 100_000]);
    await expect(read({ ...f, hash: '00'.repeat(32) })).rejects.toThrow('hash mismatch');
  });
  it('rejects truncated and corrupt files', async () => {
    await expect(read(write(frame(Buffer.from('hello')).subarray(0, 6)))).rejects.toThrow('truncated');
    await expect(read(write(Buffer.from('00000005aabb', 'hex')))).rejects.toThrow('corrupt');
  });
  it('rejects an unknown entry kind', () => {
    expect(() => readPrefix(Buffer.from('00000009'.repeat(4), 'hex'), false)).toThrow('unknown bucket entry');
  });
});
