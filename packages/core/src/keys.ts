import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { bigIntToBytes, bytesToBigInt, concat, toHex } from './bytes.js';
import { KEY_HASH_DOMAIN } from './config.js';
import { decodePoint, type CurveName, type Group, type PointProblem } from './curves.js';

/** Points are in the host encoding: uncompressed, big-endian, Fp2 as c1 then c0. */
export interface Groth16Key {
  system: 'groth16';
  curve: CurveName;
  alpha: Uint8Array;
  beta: Uint8Array;
  gamma: Uint8Array;
  delta: Uint8Array;
  ic: Uint8Array[];
}

/** `bb-0.87` is 1,760 bytes with a u64 header; `bb-6` is 1,888 bytes with a 32-byte-word header. */
/** `bb-pre-6` has the length of a bb 6 key but `pub_inputs_offset` 1. We have not pinned the versions that write it. */
export type HonkFormat = 'bb-0.87' | 'bb-pre-6' | 'bb-6';
export interface UltraHonkKey {
  system: 'ultrahonk';
  curve: 'bn254';
  format: HonkFormat;
  raw: Uint8Array;
  logCircuitSize: number;
  /** Inputs the circuit declares, or null when the key format does not let us tell. */
  publicInputs: number | null;
}
export type VerifyingKey = Groth16Key | UltraHonkKey;

export interface KeyProblem {
  element: string;
  problem: PointProblem | 'no-ic-points' | 'too-many-ic-points' | 'infinity' | 'header';
}

export const MAX_IC_POINTS = 1024;

export function validateGroth16(key: Groth16Key): KeyProblem[] {
  const problems: KeyProblem[] = [];
  if (key.ic.length === 0) problems.push({ element: 'ic', problem: 'no-ic-points' });
  if (key.ic.length > MAX_IC_POINTS) return [{ element: 'ic', problem: 'too-many-ic-points' }];
  const check = (element: string, group: Group, bytes: Uint8Array, infinityAllowed: boolean) => {
    const r = decodePoint(key.curve, group, bytes);
    if (!r.ok) problems.push({ element, problem: r.problem });
    else if (r.infinity && !infinityAllowed) problems.push({ element, problem: 'infinity' });
  };
  check('alpha', 'g1', key.alpha, false);
  check('beta', 'g2', key.beta, false);
  check('gamma', 'g2', key.gamma, false);
  check('delta', 'g2', key.delta, false);
  // Infinity in ic is well formed. VKS009 reports what it means.
  key.ic.forEach((p, i) => check(`ic[${i}]`, 'g1', p, true));
  return problems;
}

export const HONK_LENGTHS: Record<number, HonkFormat> = { 1760: 'bb-0.87', 1888: 'bb-6' };

/**
 * Words the key header counts as public inputs but the circuit author did not declare: the pairing point
 * accumulator. PAIRING_POINTS_SIZE in bb 6.1.0, and PAIRING_POINT_OBJECT_LENGTH in bb 0.87.
 */
const PAIRING_WORDS: Partial<Record<HonkFormat, bigint>> = { 'bb-6': 8n, 'bb-0.87': 16n };

/** Reads a Barretenberg UltraKeccak verifying key. Returns null unless the header and every point are valid. */
export function parseUltraHonk(raw: Uint8Array): UltraHonkKey | null {
  let format = HONK_LENGTHS[raw.length];
  if (!format) return null;
  let words: bigint[];
  let start: number;
  if (format === 'bb-6') {
    words = [0, 32, 64].map((o) => bytesToBigInt(raw.subarray(o, o + 32)));
    start = 96;
    if (words[0]! < 1n || words[0]! > 28n || (words[2] !== 5n && words[2] !== 1n)) return null;
    if (words[2] === 1n) format = 'bb-pre-6';
  } else {
    // circuit_size, log_circuit_size, public_inputs_size, pub_inputs_offset
    words = [0, 8, 16, 24].map((o) => bytesToBigInt(raw.subarray(o, o + 8)));
    start = 32;
    if (words[1]! < 1n || words[1]! > 28n || words[0] !== 1n << words[1]!) return null;
    words = [words[1]!, words[2]!];
  }
  const internal = PAIRING_WORDS[format];
  if (words[1]! < (internal ?? 0n) || words[1]! > 1_000_000n) return null;
  let finite = 0;
  for (let o = start; o < raw.length; o += 64) {
    const p = decodePoint('bn254', 'g1', raw.subarray(o, o + 64));
    if (!p.ok) return null;
    if (!p.infinity) finite++;
  }
  if (finite === 0) return null;
  return {
    system: 'ultrahonk',
    curve: 'bn254',
    format,
    raw: Uint8Array.from(raw),
    logCircuitSize: Number(words[0]),
    publicInputs: internal === undefined ? null : Number(words[1]! - internal),
  };
}

/** The bytes that are hashed. docs/VK-HASH.md is the specification. */
export function canonicalKeyBytes(key: VerifyingKey): Uint8Array {
  const tag = (s: string) => {
    const b = utf8ToBytes(s);
    return concat(new Uint8Array([b.length]), b);
  };
  const head = concat(tag(KEY_HASH_DOMAIN), tag(key.system), tag(key.curve));
  if (key.system === 'ultrahonk') return concat(head, tag(key.format), key.raw);
  return concat(head, bigIntToBytes(BigInt(key.ic.length), 4), key.alpha, key.beta, key.gamma, key.delta, ...key.ic);
}

export const keyHash = (key: VerifyingKey): string => toHex(sha256(canonicalKeyBytes(key)));

/** Reads the `verification_key.json` that snarkjs exports. */
export function fromSnarkjs(json: unknown): Groth16Key {
  const o = json as Record<string, unknown>;
  if (o['protocol'] !== 'groth16') throw new Error('not a Groth16 verification key');
  const curves: Record<string, CurveName> = { bn128: 'bn254', bn254: 'bn254', bls12381: 'bls12-381' };
  const curve = curves[String(o['curve']).toLowerCase()];
  if (!curve) throw new Error(`unsupported curve ${String(o['curve'])}`);
  const size = curve === 'bn254' ? 32 : 48;
  const num = (v: unknown) => {
    if (typeof v !== 'string' || !/^\d{1,120}$/.test(v)) throw new Error('coordinates must be decimal strings');
    return BigInt(v);
  };
  const infinity = (group: Group) => {
    const b = new Uint8Array(size * (group === 'g1' ? 2 : 4));
    if (curve === 'bls12-381') b[0] = 0x40;
    return b;
  };
  const g1 = (v: unknown): Uint8Array => {
    const a = v as unknown[];
    if (!Array.isArray(a) || a.length !== 3) throw new Error('expected a G1 point');
    if (num(a[2]) === 0n) return infinity('g1');
    if (num(a[2]) !== 1n) throw new Error('expected affine coordinates');
    return concat(bigIntToBytes(num(a[0]), size), bigIntToBytes(num(a[1]), size));
  };
  const g2 = (v: unknown): Uint8Array => {
    const a = v as unknown[][];
    if (!Array.isArray(a) || a.length !== 3) throw new Error('expected a G2 point');
    if (num(a[2]?.[0]) === 0n && num(a[2]?.[1]) === 0n) return infinity('g2');
    if (num(a[2]?.[0]) !== 1n || num(a[2]?.[1]) !== 0n) throw new Error('expected affine coordinates');
    // snarkjs writes c0 first; the host encoding is c1 first.
    return concat(...[a[0]![1], a[0]![0], a[1]![1], a[1]![0]].map((x) => bigIntToBytes(num(x), size)));
  };
  if (!Array.isArray(o['IC'])) throw new Error('missing IC');
  return {
    system: 'groth16',
    curve,
    alpha: g1(o['vk_alpha_1']),
    beta: g2(o['vk_beta_2']),
    gamma: g2(o['vk_gamma_2']),
    delta: g2(o['vk_delta_2']),
    ic: (o['IC'] as unknown[]).map(g1),
  };
}
