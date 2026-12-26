import { fromHex, toHex } from './bytes.js';
import type { CurveName } from './curves.js';
import { extractFromData, findEmbeddedPoints, roleOf, type EmbeddedPoint, type FoundKey } from './extract.js';
import { parseMeta, parseSpec, type ContractSpec } from './spec.js';
import { importKeys, parseWasm, reachableImports, type WasmModule } from './wasm.js';

export type Kind =
  | 'groth16-verifier'
  | 'ultrahonk-verifier'
  | 'risc0-verifier'
  | 'other-pairing'
  | 'verifier-caller'
  | 'unclassified'
  | 'none';
export type Confidence = 'high' | 'medium' | 'low';

export interface Classification {
  kind: Kind;
  curves: CurveName[];
  confidence: Confidence;
  reasons: string[];
}
export const isZkVerifier = (k: Kind): boolean =>
  k === 'groth16-verifier' || k === 'ultrahonk-verifier' || k === 'risc0-verifier';

/** Aztec's [x]_2, fixed in every Barretenberg UltraHonk verifier (LHS_G2_BYTES in rs-soroban-ultrahonk). */
export const AZTEC_SRS_G2 = fromHex(
  '260e01b251f6f1c7e7ff4e580791dee8ea51d87a358e038b4efe30fac09383c10118c4d5b837bcc2bc89b5b398b5974e9f5944073b32078b7e231fec938883b004fc6369f7110fe3d25156c1bb9a72859cf2a04641f99ba4ee413c80da6a5fe422febda3c0c0632a56475b4214e5615e11e6dd3f96e6cea2854a87d4dacc5e55',
);
const SRS_HEX = toHex(AZTEC_SRS_G2);

/** Key hash of the RISC Zero 3.0.0 Groth16 verifying key, from stellar-risc0-verifier parameters.json. */
export const RISC0_KEY_HASHES: Readonly<Record<string, string>> = {
  '0d16f1f43d6b915de72cdf080fa1033cc8dbcad5c428d6fd68de8debdd4872a5': '3.0.0',
};

export interface WasmAnalysis {
  module: WasmModule;
  spec: ContractSpec | null;
  meta: [string, string][];
  imports: Set<string>;
  curves: CurveName[];
  /** Host functions reachable from each export, or null when the code could not be decoded. */
  reach: Map<string, Set<string>> | null;
  embeddedKeys: FoundKey[];
  embeddedPoints: EmbeddedPoint[];
  classification: Classification;
}

const BN_PAIRING = 'c.o';
const BLS_PAIRING = 'c.g';
const HASH_TO_CURVE = ['c.8', 'c.9', 'c.e', 'c.f'];
const POSEIDON = ['c.p', 'c.q'];
export const STORAGE_WRITE = 'l._';
export const UPGRADE = ['l.6', 'l.j'] as const;
const CROSS_CALL = ['d._', 'd.0'];

export function analyseWasm(bytes: Uint8Array): WasmAnalysis {
  const module = parseWasm(bytes);
  const imports = importKeys(module);
  const curves: CurveName[] = [];
  if (imports.has(BN_PAIRING)) curves.push('bn254');
  if (imports.has(BLS_PAIRING)) curves.push('bls12-381');
  const spec = parseSpec(module);
  const embedded = curves.length > 0 ? extractFromData(module.data, curves) : { keys: [], points: [] };
  const base = {
    module,
    spec,
    imports,
    curves,
    meta: parseMeta(module),
    reach: reachableImports(module),
    embeddedKeys: embedded.keys,
    embeddedPoints: embedded.points,
  };
  return { ...base, classification: classify(base) };
}

/** A spec struct whose fields are the five parts of a Groth16 key. */
export function groth16Struct(spec: ContractSpec | null): string | null {
  for (const [name, fields] of spec?.structs ?? []) {
    const roles = new Set(fields.map((f) => roleOf(f.name)).filter((r) => r !== null));
    if (roles.size === 5) return name;
  }
  return null;
}

/** True when a function takes a whole Groth16 key as separate points, in the order alpha, beta, gamma, delta, ic. */
export function takesLooseKey(inputs: readonly { type: string }[]): boolean {
  const types = inputs.map((i) => i.type).join(' ');
  return [64, 96].some((n) =>
    types.includes(`BytesN<${n}> BytesN<${2 * n}> BytesN<${2 * n}> BytesN<${2 * n}> Vec<BytesN<${n}>>`),
  );
}

/** A spec struct whose fields are exactly the three points of a Groth16 proof. */
function proofStruct(spec: ContractSpec | null): string | null {
  for (const [name, fields] of spec?.structs ?? []) {
    const names = fields.map((f) => f.name.toLowerCase().replace(/^(pi|proof)?_?/, '')[0]).sort();
    if (fields.length === 3 && names.join('') === 'abc') return name;
  }
  return null;
}

/** Field names of the key as they appear in the data section, where the SDK stores map keys. */
function keyFieldStrings(module: WasmModule): boolean {
  const text = module.data.map((d) => Buffer.from(d.bytes).toString('latin1')).join('\0');
  return /alpha(betadeltagamma|_g1|_1)|AlphaG1/.test(text) && /delta/i.test(text) && /gamma/i.test(text);
}

function classify(a: Omit<WasmAnalysis, 'classification'>): Classification {
  const { imports, spec, curves } = a;
  const result = (kind: Kind, confidence: Confidence, ...reasons: string[]): Classification => ({
    kind,
    curves,
    confidence,
    reasons,
  });
  const pairing = curves.length > 0;
  const keyStruct = groth16Struct(spec);
  const proof = proofStruct(spec);

  if (pairing) {
    const imported = `Imports the ${curves.join(' and ')} pairing check`;
    const risc0 = a.embeddedKeys.find((k) => RISC0_KEY_HASHES[k.hash]);
    if (risc0) {
      return result(
        'risc0-verifier',
        'high',
        imported,
        `Contains the official RISC Zero ${RISC0_KEY_HASHES[risc0.hash]} verifying key`,
      );
    }
    const functions = new Set(spec?.functions.map((f) => f.name));
    if (curves.includes('bn254') && functions.has('verify_integrity') && functions.has('selector')) {
      return result(
        'risc0-verifier',
        'medium',
        imported,
        'Has the RISC Zero verifier interface, but not a known RISC Zero key',
      );
    }
    const srs = a.embeddedPoints.some((p) => toHex(p.bytes) === SRS_HEX);
    const honkKey = a.embeddedKeys.some((k) => k.key.system === 'ultrahonk');
    if (srs || honkKey) {
      return result('ultrahonk-verifier', srs ? 'high' : 'medium', imported,
        srs ? 'Contains the Aztec setup point used by every Barretenberg UltraHonk verifier' : 'Contains an UltraHonk verifying key'); // prettier-ignore
    }
    if (a.embeddedKeys.length > 0)
      return result('groth16-verifier', 'high', imported, 'Contains a valid Groth16 verifying key');
    if (keyStruct)
      return result('groth16-verifier', 'high', imported, `Its interface defines a Groth16 key type, ${keyStruct}`);
    const loose = spec?.functions.find((f) => takesLooseKey(f.inputs));
    if (loose) {
      return result('groth16-verifier', 'medium', imported, `${loose.name} takes points in the shape of a Groth16 key`);
    }
    // Only named key parts count beyond this point. Points and pairings alone also fit signatures.
    if (keyFieldStrings(a.module)) {
      return result('groth16-verifier', proof ? 'high' : 'medium', imported, 'Stores values named after the parts of a Groth16 key',
        ...(proof ? [`Its interface defines a proof type, ${proof}`] : [])); // prettier-ignore
    }
    if (HASH_TO_CURVE.some((f) => imports.has(f))) {
      return result(
        'other-pairing',
        'high',
        imported,
        'Hashes messages to the curve, as BLS signatures and drand do, and has no sign of a ZK key',
      );
    }
    if (proof)
      return result('groth16-verifier', 'medium', imported, `Its interface defines a three-point proof type, ${proof}`);
    return result('unclassified', 'low', imported, 'No key, proof type or signature pattern was recognised');
  }
  if (CROSS_CALL.some((f) => imports.has(f)) && (proof || keyStruct)) {
    return result('verifier-caller', 'medium',
      `Its interface defines ${[proof && `a proof type, ${proof}`, keyStruct && `a key type, ${keyStruct}`].filter(Boolean).join(' and ')}, but it has no pairing check of its own`,
      'It can call other contracts, so it probably relies on a separate verifier (inferred)'); // prettier-ignore
  }
  if (POSEIDON.some((f) => imports.has(f))) {
    return result(
      'unclassified',
      'low',
      'Uses a Poseidon hash function, which is common in ZK applications, but has no pairing check',
    );
  }
  return result(
    'none',
    'high',
    'Uses no pairing or Poseidon host function. Pairing maths done inside the Wasm would be missed',
  );
}

export { findEmbeddedPoints };
