/**
 * Readers for the binary files snarkjs writes (.ptau, .zkey, .r1cs). Written from the file layout, so no
 * GPL code is used here. These readers extract facts. Checking a transcript is left to snarkjs itself,
 * run as a separate program.
 */
import { bigIntToBytes, bytesToBigInt, concat } from './bytes.js';
import { CURVES, type CurveName } from './curves.js';
import type { Groth16Key } from './keys.js';

export class BinFileError extends Error {
  override name = 'BinFileError';
}
type Section = { offset: number; size: number };

function sections(b: Uint8Array, magic: string): Map<number, Section> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 12 || Buffer.from(b.subarray(0, 4)).toString('latin1') !== magic) {
    throw new BinFileError(`not a ${magic} file`);
  }
  const count = v.getUint32(8, true);
  if (count > 64) throw new BinFileError('too many sections');
  const out = new Map<number, Section>();
  let pos = 12;
  for (let i = 0; i < count; i++) {
    if (pos + 12 > b.length) throw new BinFileError('truncated');
    const type = v.getUint32(pos, true);
    const size = Number(v.getBigUint64(pos + 4, true));
    pos += 12;
    if (size > b.length - pos) throw new BinFileError('truncated');
    if (out.has(type)) throw new BinFileError('repeated section');
    out.set(type, { offset: pos, size });
    pos += size;
  }
  return out;
}

class Cursor {
  constructor(
    readonly b: Uint8Array,
    public pos: number,
    readonly end: number,
  ) {}
  take(n: number): Uint8Array {
    if (n < 0 || this.pos + n > this.end) throw new BinFileError('truncated');
    this.pos += n;
    return this.b.subarray(this.pos - n, this.pos);
  }
  u8 = () => this.take(1)[0]!;
  u32 = () => Number(this.little(4));
  little = (n: number) => bytesToBigInt(Uint8Array.from(this.take(n)).reverse());
}
function cursor(b: Uint8Array, s: Map<number, Section>, id: number): Cursor {
  const sec = s.get(id);
  if (!sec) throw new BinFileError(`missing section ${id}`);
  return new Cursor(b, sec.offset, sec.offset + sec.size);
}

function curveOf(q: bigint): CurveName {
  const c = (Object.keys(CURVES) as CurveName[]).find((n) => CURVES[n].p === q);
  if (!c) throw new BinFileError('unsupported curve');
  return c;
}

const inverses = new Map<CurveName, bigint>();
/** Undoes the Montgomery form that these files use for coordinates. */
function fromMontgomery(curve: CurveName, v: bigint): bigint {
  const { p, size } = CURVES[curve];
  let inv = inverses.get(curve);
  if (inv === undefined) {
    let base = (1n << BigInt(size * 8)) % p;
    inv = 1n;
    for (let e = p - 2n; e > 0n; e >>= 1n) {
      if (e & 1n) inv = (inv * base) % p;
      base = (base * base) % p;
    }
    inverses.set(curve, inv);
  }
  return (v * inv) % p;
}
function point(c: Cursor, curve: CurveName, group: 'g1' | 'g2'): Uint8Array {
  const { size, p } = CURVES[curve];
  const v = Array.from({ length: group === 'g1' ? 2 : 4 }, () => {
    const raw = c.little(size);
    if (raw >= p) throw new BinFileError('coordinate out of range');
    return bigIntToBytes(fromMontgomery(curve, raw), size);
  });
  if (v.every((x) => x.every((n) => n === 0))) {
    const zero = concat(...v);
    if (curve === 'bls12-381') zero[0] = 0x40;
    return zero;
  }
  // The files store Fp2 as c0 then c1; the host encoding is the reverse.
  return group === 'g1' ? concat(...v) : concat(v[1]!, v[0]!, v[3]!, v[2]!);
}

export interface PtauInfo {
  curve: CurveName;
  power: number;
  ceremonyPower: number;
  contributions: number;
  alpha: Uint8Array;
  beta: Uint8Array;
}
export function readPtau(b: Uint8Array): PtauInfo {
  const s = sections(b, 'ptau');
  const h = cursor(b, s, 1);
  const n8 = h.u32();
  const curve = curveOf(h.little(n8));
  const power = h.u32();
  const ceremonyPower = h.u32();
  return {
    curve,
    power,
    ceremonyPower,
    contributions: cursor(b, s, 7).u32(),
    // Section 4 holds alpha·tau^i in G1 and section 6 holds beta in G2.
    alpha: point(cursor(b, s, 4), curve, 'g1'),
    beta: point(cursor(b, s, 6), curve, 'g2'),
  };
}

export interface ZkeyContribution {
  /** 0 is an ordinary contribution, 1 is a random beacon. */
  type: number;
  name: string | null;
}
export interface ZkeyInfo {
  key: Groth16Key;
  publicInputs: number;
  contributions: ZkeyContribution[];
}
export function readZkey(b: Uint8Array): ZkeyInfo {
  const s = sections(b, 'zkey');
  if (cursor(b, s, 1).u32() !== 1) throw new BinFileError('not a Groth16 proving key');
  const h = cursor(b, s, 2);
  const curve = curveOf(h.little(h.u32()));
  h.take(h.u32());
  h.u32();
  const publicInputs = h.u32();
  h.u32();
  const alpha = point(h, curve, 'g1');
  point(h, curve, 'g1');
  const beta = point(h, curve, 'g2');
  const gamma = point(h, curve, 'g2');
  point(h, curve, 'g1');
  const delta = point(h, curve, 'g2');
  if (publicInputs > 100_000) throw new BinFileError('too many public inputs');
  const icSection = cursor(b, s, 3);
  const ic = Array.from({ length: publicInputs + 1 }, () => point(icSection, curve, 'g1'));

  const m = cursor(b, s, 10);
  m.take(64);
  const count = m.u32();
  if (count > 100_000) throw new BinFileError('too many contributions');
  const contributions: ZkeyContribution[] = [];
  const { size } = CURVES[curve];
  for (let i = 0; i < count; i++) {
    // deltaAfter, g1_s, g1_sx, g2_spx, transcript
    m.take(size * 2 * 3 + size * 4 + 64);
    const type = m.u32();
    const params = new Cursor(b, m.pos + 4, m.pos + 4 + m.u32());
    m.take(params.end - params.pos);
    let name: string | null = null;
    while (params.pos < params.end) {
      const tag = params.u8();
      if (tag === 1) name = Buffer.from(params.take(params.u8())).toString('utf8');
      else if (tag === 2) params.u8();
      else if (tag === 3) params.take(params.u8());
      else break;
    }
    contributions.push({ type, name });
  }
  return { key: { system: 'groth16', curve, alpha, beta, gamma, delta, ic }, publicInputs, contributions };
}

export interface R1csInfo {
  curve: CurveName;
  constraints: number;
  publicInputs: number;
}
export function readR1cs(b: Uint8Array): R1csInfo {
  const h = cursor(b, sections(b, 'r1cs'), 1);
  const r = h.little(h.u32());
  const curve = (Object.keys(CURVES) as CurveName[]).find((n) => CURVES[n].r === r);
  if (!curve) throw new BinFileError('unsupported curve');
  h.u32();
  const outputs = h.u32();
  const inputs = h.u32();
  h.u32();
  h.take(8);
  return { curve, constraints: h.u32(), publicInputs: outputs + inputs };
}
