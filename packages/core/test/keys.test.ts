import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canonicalKeyBytes,
  concat,
  CURVES,
  decodePoint,
  deltaMultipleOfGamma,
  encodePoint,
  fromPackedBytes,
  fromSnarkjs,
  generator,
  isInfinity,
  keyHash,
  KNOWN_SETUPS,
  parseUltraHonk,
  readPtau,
  readR1cs,
  readZkey,
  toHex,
  validateGroth16,
  type CurveName,
  type Groth16Key,
} from '../src/index.js';

const keys = new URL('../../../fixtures/keys/', import.meta.url);
const file = (curve: CurveName, name: string) => new Uint8Array(readFileSync(new URL(`${curve}/${name}`, keys)));
const curves: CurveName[] = ['bn254', 'bls12-381'];

describe.each(curves)('%s keys', (curve) => {
  const zkey = (n: number) => readZkey(file(curve, `c${n}.zkey`));
  const key = (n: number) => zkey(n).key;

  it('reads the same key from .zkey, snarkjs JSON and packed bytes', () => {
    for (const n of [1, 3]) {
      const k = key(n);
      expect(validateGroth16(k)).toEqual([]);
      expect(keyHash(fromSnarkjs(JSON.parse(Buffer.from(file(curve, `c${n}.vk.json`)).toString())))).toBe(keyHash(k));
      const packed = fromPackedBytes(file(curve, `c${n}.key.bin`));
      expect(packed && keyHash(packed)).toBe(keyHash(k));
    }
  });

  it('reads the contribution list', () => {
    expect(zkey(0).contributions).toEqual([]);
    expect(zkey(1).contributions).toEqual([{ type: 0, name: 'first' }]);
    expect(zkey(3).contributions).toEqual([
      { type: 0, name: 'first' },
      { type: 0, name: 'second' },
      { type: 1, name: 'beacon' },
    ]);
  });

  it('finds a missing phase 2 contribution, and only that', () => {
    expect(deltaMultipleOfGamma(key(0))).toBe(1);
    expect(deltaMultipleOfGamma(key(1))).toBeNull();
    expect(deltaMultipleOfGamma(key(3))).toBeNull();
  });

  it('finds small positive and negative multiples of gamma', () => {
    const k = key(1);
    const g = decodePoint(curve, 'g2', k.gamma);
    if (!g.ok) throw new Error('bad fixture');
    const times = (n: bigint) => (g.point as InstanceType<typeof CURVES.bn254.g2>).multiplyUnsafe(n);
    expect(deltaMultipleOfGamma({ ...k, delta: encodePoint(curve, 'g2', times(5n)) })).toBe(5);
    expect(deltaMultipleOfGamma({ ...k, delta: encodePoint(curve, 'g2', times(5n).negate()) })).toBe(-5);
    expect(deltaMultipleOfGamma({ ...k, delta: encodePoint(curve, 'g2', times(65n)) })).toBeNull();
  });

  it('recognises the public ceremony', () => {
    const p = readPtau(file(curve, 'setup.ptau'));
    const known = KNOWN_SETUPS.find((s) => s.alpha === toHex(p.alpha));
    expect(known?.beta).toBe(toHex(p.beta));
    expect(toHex(key(1).alpha)).toBe(known?.alpha);
  });

  it('reads circuit facts', () => {
    expect(readR1cs(file(curve, 'multiplier.r1cs'))).toEqual({ curve, constraints: 1, publicInputs: 1 });
  });

  it('rejects damaged points', () => {
    const k = key(1);
    const flip = (b: Uint8Array) => Uint8Array.from(b, (x, i) => (i === b.length - 1 ? x ^ 1 : x));
    const problems = (change: Partial<Groth16Key>) => validateGroth16({ ...k, ...change }).map((p) => p.problem);
    expect(problems({ alpha: flip(k.alpha) })).toEqual(['not-on-curve']);
    expect(problems({ delta: flip(k.delta) })).toEqual(['not-on-curve']);
    expect(problems({ alpha: k.alpha.subarray(1) })).toEqual(['length']);
    expect(problems({ ic: [] })).toEqual(['no-ic-points']);
    const infinity = encodePoint(curve, 'g1', CURVES[curve].g1.ZERO);
    expect(isInfinity(curve, infinity)).toBe(true);
    expect(problems({ alpha: infinity })).toEqual(['infinity']);
    expect(problems({ ic: [k.ic[0]!, infinity] })).toEqual([]);
  });

  it('gives different keys different hashes', () => {
    const k = key(1);
    const hashes = [k, key(0), key(3), { ...k, ic: [k.ic[1]!, k.ic[0]!] }, { ...k, ic: [k.ic[0]!] }].map(keyHash);
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});

describe('points', () => {
  it('rejects a point on the twist but outside the subgroup', () => {
    // Try x = 0, 1, 2… until x³ + b' is a square. A random curve point is almost never in the subgroup.
    for (const curve of curves) {
      const P = CURVES[curve].g2;
      const Fp2 = P.Fp;
      let found = false;
      for (let i = 1n; i < 50n && !found; i++) {
        const x = Fp2.create({ c0: i, c1: 0n });
        const rhs = Fp2.add(Fp2.mul(Fp2.sqr(x), x), P.CURVE().b);
        let y;
        try {
          y = Fp2.sqrt(rhs);
        } catch {
          continue;
        }
        const bytes = encodePoint(curve, 'g2', P.fromAffine({ x, y }));
        expect(decodePoint(curve, 'g2', bytes)).toEqual({ ok: false, problem: 'not-in-subgroup' });
        found = true;
      }
      expect(found).toBe(true);
    }
  });

  it('follows the host encoding rules for flags, range and infinity', () => {
    const bls = generator('bls12-381', 'g1');
    for (const flag of [0x80, 0x40, 0x20]) {
      const b = Uint8Array.from(bls);
      b[0]! |= flag;
      expect(decodePoint('bls12-381', 'g1', b)).toEqual({ ok: false, problem: 'encoding' });
    }
    expect(decodePoint('bls12-381', 'g1', new Uint8Array(96)).ok).toBe(false);
    expect(decodePoint('bn254', 'g1', new Uint8Array(64))).toMatchObject({ ok: true, infinity: true });
    // x + p is the same field element, but not a canonical encoding.
    const g = generator('bn254', 'g1');
    const x = Buffer.from((1n + CURVES.bn254.p).toString(16).padStart(64, '0'), 'hex');
    expect(decodePoint('bn254', 'g1', concat(x, g.subarray(32)))).toEqual({ ok: false, problem: 'encoding' });
  });
});

describe('UltraHonk keys', () => {
  const raw = new Uint8Array(readFileSync(new URL('../ultrahonk/simple_circuit.vk', keys)));
  it('reads a Barretenberg 6 key', () => {
    expect(parseUltraHonk(raw)).toMatchObject({ format: 'bb-6', system: 'ultrahonk' });
  });
  it('reads an earlier 1,888-byte key without guessing its input count', () => {
    const older = Uint8Array.from(raw);
    older[95] = 1;
    expect(parseUltraHonk(older)).toMatchObject({ format: 'bb-pre-6', publicInputs: null });
    older[95] = 2;
    expect(parseUltraHonk(older)).toBeNull();
  });
  it('rejects a damaged header or point', () => {
    for (const at of [0, 95, 200]) {
      const bad = Uint8Array.from(raw);
      bad[at]! ^= 1;
      expect(parseUltraHonk(bad)).toBeNull();
    }
    expect(parseUltraHonk(new Uint8Array(1888))).toBeNull();
    expect(parseUltraHonk(new Uint8Array(1760))).toBeNull();
  });
});

describe('docs/VK-HASH.md test vectors', () => {
  const vectors = JSON.parse(readFileSync(new URL('../vk-hash-vectors.json', keys), 'utf8')) as {
    name: string;
    preimage: string;
    hash: string;
    source: string;
  }[];
  it.each(vectors)('$name', (v) => {
    const raw = new Uint8Array(readFileSync(new URL(`../../${v.source}`, keys)));
    const key = fromPackedBytes(raw)!;
    expect(toHex(canonicalKeyBytes(key))).toBe(v.preimage);
    expect(keyHash(key)).toBe(v.hash);
  });
});
