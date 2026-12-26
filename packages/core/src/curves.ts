import { bls12_381 } from '@noble/curves/bls12-381.js';
import { bn254 } from '@noble/curves/bn254.js';
import { bigIntToBytes, bytesToBigInt, concat, isZero, toHex } from './bytes.js';

export type CurveName = 'bn254' | 'bls12-381';
export type Group = 'g1' | 'g2';

export type G1 = InstanceType<typeof bn254.G1.Point>;
export type G2 = InstanceType<typeof bn254.G2.Point>;

interface CurveInfo {
  /** Bytes per base field element. */
  size: 32 | 48;
  p: bigint;
  r: bigint;
  g1: typeof bn254.G1.Point;
  g2: typeof bn254.G2.Point;
}

export const CURVES: Record<CurveName, CurveInfo> = {
  bn254: { size: 32, p: bn254.fields.Fp.ORDER, r: bn254.fields.Fr.ORDER, g1: bn254.G1.Point, g2: bn254.G2.Point },
  'bls12-381': {
    size: 48,
    p: bls12_381.fields.Fp.ORDER,
    r: bls12_381.fields.Fr.ORDER,
    g1: bls12_381.G1.Point as unknown as typeof bn254.G1.Point,
    g2: bls12_381.G2.Point as unknown as typeof bn254.G2.Point,
  },
};

export const pointLength = (curve: CurveName, group: Group): number => CURVES[curve].size * (group === 'g1' ? 2 : 4);

export type PointProblem = 'length' | 'encoding' | 'not-on-curve' | 'not-in-subgroup';
export type PointResult =
  { ok: true; infinity: boolean; group: Group; point: G1 | G2 } | { ok: false; problem: PointProblem };

/** Results by curve, group and bytes. The same keys appear in thousands of contracts, and subgroup checks are slow. */
const decoded = new Map<string, PointResult>();

/** Decodes a point in the host encoding of CAP-0059 and CAP-0074, and checks curve and subgroup membership. */
export function decodePoint(curve: CurveName, group: Group, bytes: Uint8Array): PointResult {
  if (bytes.length !== pointLength(curve, group)) return { ok: false, problem: 'length' };
  const id = `${curve} ${group} ${toHex(bytes)}`;
  let result = decoded.get(id);
  if (!result) {
    result = decode(curve, group, bytes);
    if (decoded.size >= 20_000) decoded.clear();
    decoded.set(id, result);
  }
  return result;
}

function decode(curve: CurveName, group: Group, bytes: Uint8Array): PointResult {
  const c = CURVES[curve];
  if (bytes.length !== pointLength(curve, group)) return { ok: false, problem: 'length' };
  const P = group === 'g1' ? c.g1 : c.g2;
  if (curve === 'bls12-381' && bytes[0]! & 0xe0) {
    // Only the infinity flag is allowed, and only when everything else is zero.
    const rest = Uint8Array.from(bytes);
    rest[0] = 0;
    return bytes[0] === 0x40 && isZero(rest)
      ? { ok: true, infinity: true, group, point: P.ZERO as G1 }
      : { ok: false, problem: 'encoding' };
  }
  if (isZero(bytes)) {
    return curve === 'bn254'
      ? { ok: true, infinity: true, group, point: P.ZERO as G1 }
      : { ok: false, problem: 'not-on-curve' };
  }
  const v: bigint[] = [];
  for (let i = 0; i < bytes.length; i += c.size) v.push(bytesToBigInt(bytes.subarray(i, i + c.size)));
  if (v.some((x) => x >= c.p)) return { ok: false, problem: 'encoding' };
  if (!onCurve(curve, group, v)) return { ok: false, problem: 'not-on-curve' };
  // A point with y = 0 has order 2, so it is outside the subgroup. The library refuses to build one.
  if (v.slice(v.length / 2).every((x) => x === 0n)) return { ok: false, problem: 'not-in-subgroup' };
  // Fp2 is encoded c1 first.
  const point =
    group === 'g1'
      ? c.g1.fromAffine({ x: v[0]!, y: v[1]! })
      : c.g2.fromAffine({ x: { c0: v[1]!, c1: v[0]! }, y: { c0: v[3]!, c1: v[2]! } });
  // BN254 G1 has cofactor 1, so every point on the curve is in the subgroup.
  const whole = curve === 'bn254' && group === 'g1';
  if (!whole && !inSubgroup(point, c.r)) return { ok: false, problem: 'not-in-subgroup' };
  return { ok: true, infinity: false, group, point };
}

/** r·P = 0, written as (r−1)·P = −P because the library limits scalars to below r. */
function inSubgroup(point: G1 | G2, r: bigint): boolean {
  const p = point as G1;
  return p.multiplyUnsafe(r - 1n).equals(p.negate());
}

const BN_B2 = bn254.G2.Point.CURVE().b;
const BLS_B2 = bls12_381.G2.Point.CURVE().b;

/** Curve equation only, on raw coordinates in host order. Used on its own for fast scanning. */
export function onCurve(curve: CurveName, group: Group, v: readonly bigint[]): boolean {
  const { p } = CURVES[curve];
  if (group === 'g1') {
    const [x, y] = v as [bigint, bigint];
    return (y * y - x * x * x - (curve === 'bn254' ? 3n : 4n)) % p === 0n;
  }
  const [x1, x0, y1, y0] = v as [bigint, bigint, bigint, bigint];
  const b = curve === 'bn254' ? BN_B2 : BLS_B2;
  const mod = (n: bigint) => ((n % p) + p) % p;
  const sx0 = mod(x0 * x0 - x1 * x1);
  const sx1 = mod(2n * x0 * x1);
  const cx0 = mod(sx0 * x0 - sx1 * x1 + b.c0);
  const cx1 = mod(sx0 * x1 + sx1 * x0 + b.c1);
  return mod(y0 * y0 - y1 * y1) === cx0 && mod(2n * y0 * y1) === cx1;
}

/** Encodes a point in the host encoding. */
export function encodePoint(curve: CurveName, group: Group, point: G1 | G2): Uint8Array {
  const { size } = CURVES[curve];
  if ((point as G1).is0()) {
    const out = new Uint8Array(pointLength(curve, group));
    if (curve === 'bls12-381') out[0] = 0x40;
    return out;
  }
  if (group === 'g1') {
    const { x, y } = (point as G1).toAffine();
    return concat(bigIntToBytes(x, size), bigIntToBytes(y, size));
  }
  const { x, y } = (point as G2).toAffine();
  return concat(...[x.c1, x.c0, y.c1, y.c0].map((n) => bigIntToBytes(n, size)));
}

export const generator = (curve: CurveName, group: Group): Uint8Array =>
  encodePoint(curve, group, group === 'g1' ? CURVES[curve].g1.BASE : CURVES[curve].g2.BASE);

export const isInfinity = (curve: CurveName, bytes: Uint8Array): boolean =>
  curve === 'bn254' ? isZero(bytes) : bytes[0] === 0x40 && isZero(bytes.subarray(1));
