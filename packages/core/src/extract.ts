import type { xdr } from '@stellar/stellar-sdk';
import { bytesToBigInt, cleanText, concat, equalBytes, toHex } from './bytes.js';
import { CURVES, decodePoint, generator, onCurve, pointLength, type CurveName } from './curves.js';
import {
  HONK_LENGTHS,
  keyHash,
  MAX_IC_POINTS,
  parseUltraHonk,
  validateGroth16,
  type Groth16Key,
  type KeyProblem,
  type VerifyingKey,
} from './keys.js';
import { KNOWN_SETUPS } from './known-setups.js';
import type { DataSegment } from './wasm.js';

export type KeyLocation = 'instance' | 'persistent' | 'wasm-data' | 'call-argument';
export interface FoundKey {
  key: VerifyingKey;
  hash: string;
  location: KeyLocation;
  /** Where in storage, data or arguments it was found. */
  path: string;
  /** How the bytes were read as a key. */
  method: 'named-fields' | 'field-order' | 'packed-bytes' | 'data-section-layout' | 'known-setup-anchor';
}
export interface RejectedKey {
  location: KeyLocation;
  path: string;
  problems: KeyProblem[];
}
export interface Extraction {
  keys: FoundKey[];
  /** Values that are laid out like a key but fail validation. */
  rejected: RejectedKey[];
}

const MAX_DEPTH = 12;
const MAX_VALUES = 20_000;

type Role = 'alpha' | 'beta' | 'gamma' | 'delta' | 'ic';
/** Exact names seen in Groth16 code. Unknown names are not guessed at. */
const ROLE_NAMES: Record<string, Role> = {
  alpha: 'alpha', alphag1: 'alpha', alpha1: 'alpha',
  beta: 'beta', betag2: 'beta', beta2: 'beta',
  gamma: 'gamma', gammag2: 'gamma', gamma2: 'gamma',
  delta: 'delta', deltag2: 'delta', delta2: 'delta',
  ic: 'ic', icg1: 'ic', gammaabc: 'ic', gammaabcg1: 'ic',
}; // prettier-ignore

export function roleOf(name: string): Role | null {
  const n = name.toLowerCase().replaceAll('_', '');
  const direct = Object.hasOwn(ROLE_NAMES, n) ? ROLE_NAMES[n] : undefined;
  if (direct) return direct;
  const stripped = n.replace(/^vk/, '');
  return Object.hasOwn(ROLE_NAMES, stripped) ? ROLE_NAMES[stripped]! : null;
}

export function describeKey(v: xdr.ScVal): string {
  switch (v.type) {
    case 'scvSymbol':
      return cleanText(v.sym.toString());
    case 'scvString':
      return JSON.stringify(cleanText(v.str.toString(), 80));
    case 'scvVec':
      return `[${(v.vec ?? []).map(describeKey).join(', ')}]`;
    case 'scvBytes':
      return `0x${toHex(v.bytes.value).slice(0, 16)}`;
    case 'scvU32':
      return String(v.u32);
    case 'scvU64':
      return String(v.u64);
    case 'scvLedgerKeyContractInstance':
      return 'instance';
    default:
      return v.type.replace('scv', '').toLowerCase();
  }
}

/** Finds every verifying key inside a contract value. */
export function extractFromValue(value: xdr.ScVal, location: KeyLocation, path: string): Extraction {
  const out: Extraction = { keys: [], rejected: [] };
  let budget = MAX_VALUES;
  const visit = (v: xdr.ScVal, at: string, depth: number): void => {
    if (depth > MAX_DEPTH || --budget < 0) return;
    if (v.type === 'scvBytes') {
      const key = fromPackedBytes(v.bytes.value);
      if (key) add(out, key, location, at, 'packed-bytes');
      return;
    }
    if (v.type === 'scvMap') {
      const entries = v.map ?? [];
      const named = fromNamedFields(entries);
      if (named) {
        settle(out, named, location, at, 'named-fields');
        return;
      }
      for (const e of entries) visit(e.val, `${at}.${describeKey(e.key)}`, depth + 1);
      return;
    }
    if (v.type === 'scvVec') {
      const items = v.vec ?? [];
      const ordered = fromFieldOrder(items);
      if (ordered) {
        settle(out, ordered, location, at, 'field-order');
        return;
      }
      items.forEach((x, i) => visit(x, `${at}[${i}]`, depth + 1));
    }
  };
  visit(value, path, 0);
  return out;
}

function add(out: Extraction, key: VerifyingKey, location: KeyLocation, path: string, method: FoundKey['method']) {
  out.keys.push({ key, hash: keyHash(key), location, path, method });
}
function settle(
  out: Extraction,
  key: Groth16Key,
  location: KeyLocation,
  path: string,
  method: FoundKey['method'],
): void {
  const problems = validateGroth16(key);
  if (problems.length === 0) add(out, key, location, path, method);
  else out.rejected.push({ location, path, problems });
}

function u256(v: xdr.ScVal): Uint8Array | null {
  if (v.type === 'scvBytes') return v.bytes.value;
  if (v.type !== 'scvU256') return null;
  const { hiHi, hiLo, loHi, loLo } = v.u256;
  const n = (hiHi << 192n) | (hiLo << 128n) | (loHi << 64n) | loLo;
  return new Uint8Array(Buffer.from(n.toString(16).padStart(64, '0'), 'hex'));
}

/** Joins a point stored as coordinates (x and y, or nested parts) in the order it is stored. */
function pointBytes(v: xdr.ScVal, depth = 0): Uint8Array | null {
  const direct = u256(v);
  if (direct) return direct;
  if (depth > 2) return null;
  let parts: xdr.ScVal[];
  if (v.type === 'scvVec') parts = v.vec ?? [];
  else if (v.type === 'scvMap') {
    const m = new Map((v.map ?? []).map((e) => [describeKey(e.key), e.val]));
    const names = [['x', 'y'], ['c1', 'c0'], ['x1', 'x0', 'y1', 'y0'], ['x_c1', 'x_c0', 'y_c1', 'y_c0']].find(
      (n) => n.length === m.size && n.every((k) => m.has(k)),
    ); // prettier-ignore
    if (!names) return null;
    parts = names.map((n) => m.get(n)!);
  } else return null;
  if (parts.length === 0 || parts.length > 4) return null;
  const joined = parts.map((p) => pointBytes(p, depth + 1));
  return joined.every((p) => p !== null) ? concat(...joined) : null;
}

function icPoints(v: xdr.ScVal, g1: number): Uint8Array[] | null {
  if (v.type === 'scvBytes') {
    const b = v.bytes.value;
    if (b.length === 0 || b.length % g1 !== 0 || b.length / g1 > MAX_IC_POINTS) return null;
    return Array.from({ length: b.length / g1 }, (_, i) => b.subarray(i * g1, (i + 1) * g1));
  }
  if (v.type !== 'scvVec') return null;
  const items = v.vec ?? [];
  if (items.length > MAX_IC_POINTS) return null;
  const points = items.map((x) => pointBytes(x));
  return points.every((p) => p !== null) ? points : null;
}

function build(parts: Record<Role, xdr.ScVal>): Groth16Key | null {
  const [alpha, beta, gamma, delta] = [parts.alpha, parts.beta, parts.gamma, parts.delta].map((p) => pointBytes(p));
  if (!alpha || !beta || !gamma || !delta) return null;
  const curve = (Object.keys(CURVES) as CurveName[]).find((c) => pointLength(c, 'g1') === alpha.length);
  if (!curve) return null;
  const g2 = pointLength(curve, 'g2');
  if ([beta, gamma, delta].some((p) => p.length !== g2)) return null;
  const ic = icPoints(parts.ic, alpha.length);
  if (!ic) return null;
  return { system: 'groth16', curve, alpha, beta, gamma, delta, ic };
}

function fromNamedFields(entries: readonly xdr.ScMapEntry[]): Groth16Key | null {
  const parts: Partial<Record<Role, xdr.ScVal>> = {};
  for (const e of entries) {
    if (e.key.type !== 'scvSymbol' && e.key.type !== 'scvString') continue;
    const role = roleOf(describeKey(e.key).replaceAll('"', ''));
    if (!role) continue;
    if (parts[role]) return null; // Two fields claim the same role: ambiguous.
    parts[role] = e.val;
  }
  return parts.alpha && parts.beta && parts.gamma && parts.delta && parts.ic
    ? build(parts as Record<Role, xdr.ScVal>)
    : null;
}

/**
 * Reads a key whose parts are separate storage entries, such as `VkAlphaG1` and `VkGammaG2`.
 * Every role must appear exactly once across the whole storage, or nothing is read.
 */
export function extractFromEntries(
  entries: readonly xdr.ScMapEntry[],
  location: KeyLocation,
  path: string,
): Extraction {
  const out: Extraction = { keys: [], rejected: [] };
  const parts: Partial<Record<Role, xdr.ScVal>> = {};
  for (const e of entries) {
    const k = e.key;
    const symbol = k.type === 'scvVec' && k.vec?.length === 1 ? k.vec[0]! : k;
    if (symbol.type !== 'scvSymbol' && symbol.type !== 'scvString') continue;
    const role = roleOf(describeKey(symbol).replaceAll('"', ''));
    if (!role) continue;
    if (parts[role]) return out;
    parts[role] = e.val;
  }
  if (parts.alpha && parts.beta && parts.gamma && parts.delta && parts.ic) {
    const key = build(parts as Record<Role, xdr.ScVal>);
    if (key) settle(out, key, location, path, 'named-fields');
  }
  return out;
}

/** A tuple (alpha, beta, gamma, delta, ic), the order used by snarkjs, arkworks and the Stellar example. */
function fromFieldOrder(items: readonly xdr.ScVal[]): Groth16Key | null {
  if (items.length !== 5) return null;
  const [alpha, beta, gamma, delta, ic] = items as [xdr.ScVal, xdr.ScVal, xdr.ScVal, xdr.ScVal, xdr.ScVal];
  return build({ alpha, beta, gamma, delta, ic });
}

/** A single byte string: UltraHonk, or alpha, beta, gamma, delta, [ic count], ic packed together. */
export function fromPackedBytes(raw: Uint8Array): VerifyingKey | null {
  if (HONK_LENGTHS[raw.length]) {
    const honk = parseUltraHonk(raw);
    if (honk) return honk;
  }
  const found: Groth16Key[] = [];
  for (const curve of Object.keys(CURVES) as CurveName[]) {
    const g1 = pointLength(curve, 'g1');
    const g2 = pointLength(curve, 'g2');
    const fixed = g1 + 3 * g2;
    for (const countBytes of [0, 4, 8, 32]) {
      const rest = raw.length - fixed - countBytes;
      if (rest < g1 || rest % g1 !== 0 || rest / g1 > MAX_IC_POINTS) continue;
      const n = rest / g1;
      if (countBytes > 0) {
        const count = raw.subarray(fixed, fixed + countBytes);
        const be = bytesToBigInt(count);
        const le = bytesToBigInt(Uint8Array.from(count).reverse());
        // Some code stores the number of public inputs, which is one less.
        if (![be, le].some((c) => c === BigInt(n) || c === BigInt(n - 1))) continue;
      }
      const at = (o: number, len: number) => Uint8Array.from(raw.subarray(o, o + len));
      const key: Groth16Key = {
        system: 'groth16',
        curve,
        alpha: at(0, g1),
        beta: at(g1, g2),
        gamma: at(g1 + g2, g2),
        delta: at(g1 + 2 * g2, g2),
        ic: Array.from({ length: n }, (_, i) => at(fixed + countBytes + i * g1, g1)),
      };
      if (validateGroth16(key).length === 0) found.push(key);
    }
  }
  return found.length === 1 ? found[0]! : null;
}

export interface EmbeddedPoint {
  offset: number;
  group: 'g1' | 'g2';
  curve: CurveName;
  bytes: Uint8Array;
}

/** Finds curve points in the data section. A random match has a chance of about 2^-254. */
export function findEmbeddedPoints(data: readonly DataSegment[], curves: readonly CurveName[]): EmbeddedPoint[] {
  const points: EmbeddedPoint[] = [];
  for (const { base, bytes } of joinSegments(data)) {
    for (const curve of curves) {
      const { size, p } = CURVES[curve];
      const top = Number(p >> BigInt(size * 8 - 8));
      const g1 = size * 2;
      const g2 = size * 4;
      for (let o = 0; o + g1 <= bytes.length; o++) {
        // Cheap filter: a coordinate below p, and no run of zeros, which would be padding.
        if (bytes[o]! > top || bytes[o + size]! > top) continue;
        if (bytes[o]! === 0 && bytes[o + 1]! === 0 && bytes[o + 2]! === 0) continue;
        const read = (n: number) =>
          Array.from({ length: n }, (_, i) => bytesToBigInt(bytes.subarray(o + i * size, o + (i + 1) * size)));
        for (const [group, length, count] of [
          ['g2', g2, 4],
          ['g1', g1, 2],
        ] as const) {
          if (o + length > bytes.length) continue;
          const v = read(count);
          if (v.some((x) => x >= p) || !onCurve(curve, group, v)) continue;
          points.push({ offset: base + o, group, curve, bytes: Uint8Array.from(bytes.subarray(o, o + length)) });
          o += length - 1;
          break;
        }
      }
    }
  }
  return points.sort((a, b) => a.offset - b.offset);
}

/** Merges segments that touch or nearly touch. Compilers split a segment at runs of zero bytes. */
function joinSegments(data: readonly DataSegment[]): { base: number; bytes: Uint8Array }[] {
  const sorted = data.filter((d) => d.address !== null && d.bytes.length > 0).sort((a, b) => a.address! - b.address!);
  const out: { base: number; bytes: Uint8Array }[] = [];
  for (const d of sorted) {
    const last = out.at(-1);
    const gap = last ? d.address! - (last.base + last.bytes.length) : -1;
    if (last && gap >= 0 && gap <= 64) last.bytes = concat(last.bytes, new Uint8Array(gap), d.bytes);
    else out.push({ base: d.address!, bytes: d.bytes });
  }
  return out;
}

/**
 * Reads a Groth16 key embedded as constants. Accepts only one unambiguous reading:
 * alpha, beta, gamma, delta and ic stored back to back, or a gamma that is the standard generator
 * with the points in the usual order. Anything else is left unknown.
 */
export function extractFromData(
  data: readonly DataSegment[],
  curves: readonly CurveName[],
): Extraction & { points: EmbeddedPoint[] } {
  const out: Extraction & { points: EmbeddedPoint[] } = { keys: [], rejected: [], points: [] };
  for (const seg of data) {
    for (const length of Object.keys(HONK_LENGTHS).map(Number)) {
      // A Honk key starts with a header whose first bytes are zero, then small integers.
      for (let o = 0; o + length <= seg.bytes.length; o++) {
        if (seg.bytes[o] !== 0 || seg.bytes[o + 1] !== 0) continue;
        const key = quickHonkHeader(seg.bytes, o, length) ? parseUltraHonk(seg.bytes.subarray(o, o + length)) : null;
        if (key) add(out, key, 'wasm-data', `data+${(seg.address ?? 0) + o}`, 'data-section-layout');
      }
    }
  }
  const points = findEmbeddedPoints(data, curves);
  out.points = points;
  for (const curve of curves) {
    const own = points.filter((p) => p.curve === curve);
    const gen = generator(curve, 'g2');
    for (let i = 0; i + 4 < own.length; i++) {
      const [a, b, c, d] = own.slice(i, i + 4) as [EmbeddedPoint, EmbeddedPoint, EmbeddedPoint, EmbeddedPoint];
      if (a.group !== 'g1' || [b, c, d].some((p) => p.group !== 'g2')) continue;
      const packed = follows(a, b) && follows(b, c) && follows(c, d);
      if (!packed && !(equalBytes(c.bytes, gen) && !equalBytes(b.bytes, gen))) continue;
      const ic: Uint8Array[] = [];
      let last = d;
      for (let j = i + 4; j < own.length && own[j]!.group === 'g1'; j++) {
        if (packed && !follows(last, own[j]!)) break;
        // The next key's alpha is a G1 point too: stop before a point that starts another key.
        if (own[j + 1]?.group === 'g2') break;
        ic.push(own[j]!.bytes);
        last = own[j]!;
      }
      if (ic.length === 0) continue;
      const key: Groth16Key = {
        system: 'groth16',
        curve,
        alpha: a.bytes,
        beta: b.bytes,
        gamma: c.bytes,
        delta: d.bytes,
        ic,
      };
      settle(out, key, 'wasm-data', `data+${a.offset}`, 'data-section-layout');
      i += 3 + ic.length;
    }
    if (out.keys.length === 0) {
      const key = fromAnchors(own, gen, curve);
      if (key) settle(out, key.key, 'wasm-data', `data+${key.offset}`, 'known-setup-anchor');
    }
  }
  return out;
}

/**
 * The compiler may reorder the parts of a key. When alpha and beta belong to a published ceremony they
 * identify themselves, and a gamma equal to the generator does too. Then only one reading is left.
 */
function fromAnchors(
  points: EmbeddedPoint[],
  gen: Uint8Array,
  curve: CurveName,
): { key: Groth16Key; offset: number } | null {
  const g1 = points.filter((p) => p.group === 'g1');
  const g2 = points.filter((p) => p.group === 'g2');
  if (g2.length !== 3 || g1.length < 2) return null;
  for (const setup of KNOWN_SETUPS) {
    if (setup.curve !== curve) continue;
    const alpha = g1.filter((p) => toHex(p.bytes) === setup.alpha);
    const beta = g2.filter((p) => toHex(p.bytes) === setup.beta);
    if (alpha.length !== 1 || beta.length !== 1) continue;
    const rest = g2.filter((p) => p !== beta[0]);
    const gamma = rest.find((p) => equalBytes(p.bytes, gen));
    if (!gamma) return null;
    const delta = rest.find((p) => p !== gamma)!;
    const ic = g1.filter((p) => p !== alpha[0]);
    // The order of ic matters, so it must be one unbroken array.
    if (ic.some((p, i) => i > 0 && !follows(ic[i - 1]!, p))) return null;
    return {
      key: {
        system: 'groth16',
        curve,
        alpha: alpha[0]!.bytes,
        beta: beta[0]!.bytes,
        gamma: gamma.bytes,
        delta: delta.bytes,
        ic: ic.map((p) => p.bytes),
      },
      offset: points[0]!.offset,
    };
  }
  return null;
}

const follows = (a: EmbeddedPoint, b: EmbeddedPoint): boolean => a.offset + a.bytes.length === b.offset;

function quickHonkHeader(b: Uint8Array, o: number, length: number): boolean {
  const zero = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (b[o + i] !== 0) return false;
    return true;
  };
  if (length === 1888) return zero(0, 31) && zero(64, 95) && (b[o + 95] === 5 || b[o + 95] === 1);
  return zero(0, 4) && zero(8, 15) && b[o + 15]! >= 1 && b[o + 15]! <= 28;
}

/** True when a value contains at least one valid point, used to say "key-like data, layout not supported". */
export const isPoint = (curve: CurveName, bytes: Uint8Array): boolean =>
  bytes.length === pointLength(curve, 'g1') && decodePoint(curve, 'g1', bytes).ok;
