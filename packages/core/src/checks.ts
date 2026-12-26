import { equalBytes, toHex } from './bytes.js';
import { STORAGE_WRITE, UPGRADE, RISC0_KEY_HASHES, type WasmAnalysis, takesLooseKey } from './classify.js';
import { decodePoint, generator, isInfinity, type G2 } from './curves.js';
import type { FoundKey, RejectedKey } from './extract.js';
import { ENV_COMMIT } from './host-functions.generated.js';
import type { Groth16Key } from './keys.js';
import { KNOWN_SETUPS } from './known-setups.js';

export const CHECKS = {
  VKS001: 'Key readable and well formed',
  VKS002: 'Phase 2 contribution',
  VKS003: 'Phase 1 matches a public ceremony',
  VKS004: 'Phase 2 transcript',
  VKS005: 'Key matches the published circuit',
  VKS006: 'Key can be replaced',
  VKS007: 'Code can be upgraded',
  VKS008: 'Changes since first seen',
  VKS009: 'Unused public inputs',
  VKS010: 'Wasm matches published source',
  VKS011: 'Proofs hide private inputs',
  VKS012: 'Who supplies the key',
} as const;
export type CheckId = keyof typeof CHECKS;

/** How sure we are of the statement. `not-applicable` means the question does not arise. */
export type Status = 'proven' | 'claimed' | 'unknown' | 'not-applicable';
/** What a proven or claimed statement means for a user. Never set for an unknown. */
export type Finding = 'expected' | 'notice' | 'mismatch' | 'critical';

export interface CheckResult {
  id: CheckId;
  title: string;
  status: Status;
  finding: Finding | null;
  summary: string;
  /** Hash of the key this is about, when it is about one key. */
  keyHash?: string;
  evidence: { label: string; value: string }[];
  /** "How we know". */
  basis: string;
  /** "Check it yourself". */
  reproduce: string;
}

export interface StoredAddress {
  /** Storage key, such as `Admin`. */
  name: string;
  address: string;
  /** What the ledger shows about the address, when it was looked up. */
  control: string | null;
}
export interface Subject {
  target: string;
  network: string;
  wasm: WasmAnalysis;
  wasmHash: string;
  /** Set when a CAP-85 reference decides which code runs. */
  codeOwner: { contract: string; tag: string } | null;
  keys: FoundKey[];
  rejected: RejectedKey[];
  /** False when storage was not available, so a missing key may only mean "not looked at". */
  storageRead: boolean;
  /** Persistent storage cannot be listed over RPC. True only when a full ledger scan was used. */
  persistentRead: boolean;
  addresses: StoredAddress[];
  /** The UltraHonk flavour stored by the contract, if any: 0 non-ZK, 1 ZK. */
  honkFlavour: number | null;
}

type Draft = Omit<CheckResult, 'title'>;
const done = (d: Draft): CheckResult => ({ ...d, title: CHECKS[d.id] });
const hex = (b: Uint8Array) => toHex(b);
const list = (names: string[]) => names.map((n) => `\`${n}\``).join(', ');

/** Largest multiple tried in the search for delta = k·gamma. */
export const MAX_MULTIPLE = 64;

/**
 * Finds a small non-zero k with delta = k·gamma. For any known k, this proof verifies for every public input x:
 *   A = alpha, B = beta, C = −k⁻¹·vk_x
 * because e(−A,B)·e(alpha,beta) = 1 and e(vk_x,gamma)·e(C,delta) = e(vk_x − vk_x, gamma) = 1.
 */
export function deltaMultipleOfGamma(key: Groth16Key): number | null {
  const g = decodePoint(key.curve, 'g2', key.gamma);
  const d = decodePoint(key.curve, 'g2', key.delta);
  if (!g.ok || !d.ok || g.infinity || d.infinity) return null;
  const gamma = g.point as G2;
  const delta = d.point as G2;
  let sum = gamma;
  for (let k = 1; k <= MAX_MULTIPLE; k++) {
    if (sum.equals(delta)) return k;
    if (sum.negate().equals(delta)) return -k;
    sum = sum.add(gamma);
  }
  return null;
}

function honkInputs(key: FoundKey['key']): string {
  if (key.system !== 'ultrahonk' || key.publicInputs === null) {
    return 'This key format does not let us tell how many public inputs the circuit declares.';
  }
  return `Its circuit takes ${key.publicInputs} public input${key.publicInputs === 1 ? '' : 's'}.`;
}

function keyChecks(s: Subject, k: FoundKey): CheckResult[] {
  const inspect = `vkscope inspect ${s.target} --network ${s.network}`;
  const at = { label: 'Location', value: `${k.location}: ${k.path}` };
  const out: CheckResult[] = [];
  const g = k.key.system === 'groth16' ? k.key : null;
  out.push(
    done({
      id: 'VKS001',
      status: 'proven',
      finding: 'expected',
      keyHash: k.hash,
      summary: g
        ? `The Groth16 key was read. Every point is on ${g.curve} and in the right subgroup. It takes ${g.ic.length - 1} public input${g.ic.length === 2 ? '' : 's'}.`
        : `The UltraHonk key was read and every point is on the curve. ${honkInputs(k.key)}`,
      evidence: [{ label: 'Key hash', value: k.hash }, at, { label: 'Read as', value: k.method }],
      basis: 'We decoded each point and checked the curve equation and subgroup.',
      reproduce: inspect,
    }),
  );
  if (!g) {
    for (const id of ['VKS002', 'VKS003', 'VKS004', 'VKS009'] as const) {
      out.push(
        done({
          id,
          status: 'not-applicable',
          finding: null,
          keyHash: k.hash,
          summary:
            id === 'VKS009'
              ? 'This check is about Groth16 `ic` points. UltraHonk keys have none.'
              : 'UltraHonk has no setup per circuit. It relies on one shared public setup.',
          evidence: [],
          basis: 'Property of the proof system.',
          reproduce: inspect,
        }),
      );
    }
    return out;
  }

  const gen = generator(g.curve, 'g2');
  const points = [
    { label: 'gamma', value: hex(g.gamma) },
    { label: 'delta', value: hex(g.delta) },
  ];
  const multiple = deltaMultipleOfGamma(g);
  if (multiple !== null) {
    out.push(
      done({
        id: 'VKS002',
        status: 'proven',
        finding: 'critical',
        keyHash: k.hash,
        summary: `Anyone can forge proofs for this key, because \`delta\` is ${multiple === 1 ? 'equal to `gamma`' : `${multiple} times \`gamma\``}. No real phase 2 contribution was made.`,
        evidence: points,
        basis:
          'With this relation, a valid-looking proof can be written for any public input without a secret. docs/CHECKS.md has the derivation.',
        reproduce: inspect,
      }),
    );
  } else if (equalBytes(g.delta, gen)) {
    out.push(
      done({
        id: 'VKS002',
        status: 'proven',
        finding: 'notice',
        keyHash: k.hash,
        summary:
          '`delta` is the standard generator, so no secret phase 2 contribution is in this key. `gamma` is different, so the known forgery does not directly apply.',
        evidence: points,
        basis: 'We compared `delta` with the G2 generator.',
        reproduce: inspect,
      }),
    );
  } else {
    out.push(
      done({
        id: 'VKS002',
        status: 'proven',
        finding: 'expected',
        keyHash: k.hash,
        summary:
          '`delta` is not the default value and not a small multiple of `gamma`. This does not show who contributed, or that they deleted their secrets.',
        evidence: points,
        basis: `We compared \`delta\` with the generator and with multiples of \`gamma\` up to ±${MAX_MULTIPLE}.`,
        reproduce: inspect,
      }),
    );
  }

  const setup = KNOWN_SETUPS.find((x) => x.curve === g.curve && x.alpha === hex(g.alpha) && x.beta === hex(g.beta));
  const risc0 = RISC0_KEY_HASHES[k.hash];
  out.push(
    done({
      id: 'VKS003',
      status: setup ? 'proven' : 'unknown',
      finding: setup ? 'expected' : null,
      keyHash: k.hash,
      summary: setup
        ? `\`alpha\` and \`beta\` match ${setup.name}.`
        : `\`alpha\` and \`beta\` match none of the ${KNOWN_SETUPS.filter((x) => x.curve === g.curve).length} public ${g.curve} ceremonies we know. They may come from another ceremony or a private one.`,
      evidence: setup
        ? [
            { label: 'Ceremony file', value: setup.source },
            { label: 'File SHA-256', value: setup.sha256 },
          ]
        : [{ label: 'alpha', value: hex(g.alpha) }],
      basis:
        'We compared both points with those in published Powers of Tau files. A match does not cover the other powers in the file.',
      reproduce: setup ? `vkscope ptau <downloaded file>` : inspect,
    }),
    done({
      id: 'VKS004',
      status: 'unknown',
      finding: null,
      keyHash: k.hash,
      summary: risc0
        ? `This is the official RISC Zero ${risc0} key. We have not checked its ceremony transcript.`
        : 'No published proving key (`.zkey`) was given, so the phase 2 transcript was not checked.',
      evidence: [],
      basis: 'The transcript is in the `.zkey` file, not on the ledger.',
      reproduce: `vkscope verify ${s.target} --manifest vkscope.json`,
    }),
  );
  const zero = g.ic.flatMap((p, i) => (isInfinity(g.curve, p) ? [i] : []));
  const ignored = zero.filter((i) => i > 0);
  out.push(
    done({
      id: 'VKS009',
      status: 'proven',
      finding: ignored.length > 0 ? 'notice' : 'expected',
      keyHash: k.hash,
      summary:
        ignored.length > 0
          ? `Public input${ignored.length > 1 ? 's' : ''} ${ignored.join(', ')} (counting from 1) ${ignored.length > 1 ? 'have' : 'has'} no effect on verification. A proof stays valid if ${ignored.length > 1 ? 'they change' : 'it changes'}.`
          : 'No public input is dropped by the key. This does not show that the circuit uses each one correctly.',
      evidence: ignored.map((i) => ({ label: `ic[${i}]`, value: 'point at infinity' })),
      basis: 'Each public input is multiplied by its own `ic` point. If that point is infinity, the input is dropped.',
      reproduce: inspect,
    }),
  );
  return out;
}

/** Exported functions, other than the constructor, that may reach one of the given host functions. */
export function functionsReaching(w: WasmAnalysis, targets: readonly string[]): string[] | null {
  if (!w.reach) return null;
  return [...w.reach]
    .filter(([name, r]) => name !== '__constructor' && targets.some((t) => r.has(t)))
    .map(([name]) => name)
    .filter((name) => name !== '_')
    .sort();
}

function controllers(s: Subject): { label: string; value: string }[] {
  return s.addresses.map((a) => ({
    label: `Stored as ${a.name}`,
    value: a.control ? `${a.address} (${a.control})` : a.address,
  }));
}

function controlChecks(s: Subject): CheckResult[] {
  const inspect = `vkscope inspect ${s.target} --network ${s.network}`;
  const imported = UPGRADE.filter((u) => s.wasm.imports.has(u));
  const upgraders = functionsReaching(s.wasm, UPGRADE);
  const table = { label: 'Host function table', value: `rs-soroban-env ${ENV_COMMIT.slice(0, 12)}` };
  const basis =
    'A contract can change its own code only by calling one of two host functions, which must be imported. We read the imports and followed every call.';
  let code: CheckResult;
  let fixedCode = false;
  if (s.codeOwner) {
    code = done({
      id: 'VKS007',
      status: 'proven',
      finding: 'notice',
      summary: `Another contract decides which code runs here. ${s.codeOwner.contract} may be able to change it. We did not check how.`,
      evidence: [
        { label: 'Code owner', value: s.codeOwner.contract },
        { label: 'Tag', value: s.codeOwner.tag },
      ],
      basis: 'The contract instance points to code by a CAP-85 reference instead of a fixed hash.',
      reproduce: inspect,
    });
  } else if (imported.length === 0 || upgraders?.length === 0) {
    fixedCode = true;
    code = done({
      id: 'VKS007',
      status: 'proven',
      finding: 'expected',
      summary:
        imported.length === 0
          ? 'The code cannot be upgraded. It does not import any upgrade function.'
          : 'The code cannot be upgraded. No callable function leads to an upgrade.',
      evidence: [table],
      basis,
      reproduce: inspect,
    });
  } else {
    code = done({
      id: 'VKS007',
      status: 'unknown',
      finding: null,
      summary: `The code contains an upgrade function${upgraders ? `, which may be reached through ${list(upgraders)}` : ''}. Who may use it is not shown by the ledger alone.`,
      evidence: [table, ...controllers(s)],
      basis: `${basis} A stored admin address is a hint, not proof that it is checked.`,
      reproduce: inspect,
    });
  }

  const stored = s.keys.filter((k) => k.location === 'instance' || k.location === 'persistent');
  const writers = s.wasm.imports.has(STORAGE_WRITE) ? functionsReaching(s.wasm, [STORAGE_WRITE]) : [];
  let key: Draft;
  const common = { id: 'VKS006' as const, reproduce: inspect };
  if (s.keys.length === 0) {
    key = {
      ...common,
      status: 'unknown',
      finding: null,
      summary: 'We could not read the key, so we cannot say how it could change.',
      evidence: [],
      basis: 'Depends on where the key is kept.',
    };
  } else if (stored.length === 0) {
    key = {
      ...common,
      status: fixedCode ? 'proven' : 'unknown',
      finding: fixedCode ? 'expected' : null,
      summary: fixedCode
        ? 'The key cannot be replaced. It is a constant in code that cannot be upgraded.'
        : 'The key is a constant in the code, so it changes only if the code does. See VKS007.',
      evidence: [],
      basis: 'The key was found in the data section of the Wasm.',
    };
  } else if (writers?.length === 0) {
    key = {
      ...common,
      status: fixedCode ? 'proven' : 'unknown',
      finding: fixedCode ? 'expected' : null,
      summary: fixedCode
        ? 'The key cannot be replaced. After creation, no callable function can write to storage, and the code cannot be upgraded.'
        : 'No function can write to storage today, but an upgrade could change that. See VKS007.',
      evidence: [],
      basis:
        'We followed every call from each exported function. Only the constructor, which runs once, can reach the storage write function.',
    };
  } else {
    const named = (writers ?? []).filter((f) => /vk|verif.*key|verification_key|circuit|add_key|rotate/i.test(f));
    key = {
      ...common,
      status: 'unknown',
      finding: null,
      summary:
        named.length > 0
          ? `Judging by name, ${list(named)} may change the key. We have not proven what ${named.length > 1 ? 'they do' : 'it does'} or who may call ${named.length > 1 ? 'them' : 'it'}.`
          : 'The key is in storage, and some functions can write to storage. We could not tell whether any of them changes the key.',
      evidence: [
        ...(writers ? [{ label: 'Functions that may write storage', value: writers.join(', ') }] : []),
        ...controllers(s),
      ],
      basis:
        'We followed every call from each exported function to the storage write function. This shows what is possible, not what is allowed.',
    };
  }
  return [done(key), code];
}

function callerCheck(s: Subject): CheckResult {
  const reproduce = `vkscope inspect ${s.target} --network ${s.network}`;
  const spec = s.wasm.spec;
  const type = [...(spec?.structs ?? [])].find(([, f]) => ['alpha', 'beta', 'gamma', 'delta', 'ic'].every((r) => f.some((x) => x.name.toLowerCase().includes(r))))?.[0]; // prettier-ignore
  const taking = (spec?.functions ?? []).filter(
    (f) =>
      ((type && f.inputs.some((i) => i.type.includes(type))) || takesLooseKey(f.inputs)) &&
      s.wasm.curves.length > 0 &&
      ['c.o', 'c.g'].some((p) => s.wasm.reach?.get(f.name)?.has(p)),
  );
  const noKeyHere = s.keys.length === 0 && s.rejected.length === 0;
  if (taking.length > 0 && !s.wasm.imports.has('l.1') && !s.wasm.imports.has('l._') && noKeyHere) {
    return done({
      id: 'VKS012',
      status: 'proven',
      finding: 'notice',
      summary: `The caller supplies the key to ${list(taking.map((f) => f.name))}. Anyone can pass a key they made, so a successful result means nothing on its own. The contract that calls this one must fix the key.`,
      evidence: [{ label: 'Key type', value: type ?? 'five separate point arguments' }],
      basis:
        'The function takes a key as an argument, and the contract cannot read or write storage to compare it with.',
      reproduce,
    });
  }
  if (s.keys.length > 0 && taking.length === 0) {
    return done({
      id: 'VKS012',
      status: 'proven',
      finding: 'expected',
      summary: 'The contract holds its own key. No verifying function takes one from the caller.',
      evidence: [],
      basis: 'We read the key from the contract and the argument types from its interface.',
      reproduce,
    });
  }
  return done({
    id: 'VKS012',
    status: 'unknown',
    finding: null,
    summary:
      taking.length > 0
        ? `${list(taking.map((f) => f.name))} takes a key as an argument. We could not tell whether it is checked.`
        : 'We could not tell where the key comes from.',
    evidence: [],
    basis: 'Read from the contract interface.',
    reproduce,
  });
}

/** Checks that need only public ledger data. VKS005, VKS008 and VKS010 start as unknown and are filled in by other evidence. */
export function runChecks(s: Subject): CheckResult[] {
  const reproduce = `vkscope inspect ${s.target} --network ${s.network}`;
  const out: CheckResult[] = [];
  for (const k of s.keys) out.push(...keyChecks(s, k));
  for (const r of s.rejected) {
    out.push(
      done({
        id: 'VKS001',
        status: 'proven',
        finding: 'notice',
        summary: `A value laid out like a key is not valid: ${r.problems
          .slice(0, 3)
          .map((p) => `${p.element} ${p.problem}`)
          .join(', ')}.`,
        evidence: [{ label: 'Location', value: `${r.location}: ${r.path}` }],
        basis: 'We decoded each point and checked the curve equation and subgroup.',
        reproduce,
      }),
    );
  }
  if (s.keys.length === 0 && s.rejected.length === 0) {
    const reason = !s.storageRead
      ? 'Storage was not read.'
      : s.persistentRead
        ? 'We looked in storage and in the code, and found no layout we support.'
        : 'We looked in instance storage and in the code. The key may be in persistent storage, which RPC cannot list.';
    out.push(
      done({
        id: 'VKS001',
        status: 'unknown',
        finding: null,
        summary: `No key was found. ${reason}`,
        evidence: [],
        basis: 'We do not guess when a layout is not recognised.',
        reproduce,
      }),
    );
  }
  if (s.keys.length === 0 && s.wasm.classification.kind !== 'ultrahonk-verifier') {
    for (const id of ['VKS002', 'VKS003', 'VKS004', 'VKS009'] as const) {
      out.push(
        done({
          id,
          status: 'unknown',
          finding: null,
          summary: 'This needs a valid key, and we could not read one.',
          evidence: [],
          basis: 'Nothing was checked.',
          reproduce,
        }),
      );
    }
  }
  out.push(...controlChecks(s), callerCheck(s));

  if (s.wasm.classification.kind === 'ultrahonk-verifier') out.push(done(honkPrivacy(s, reproduce)));

  const meta = new Map(s.wasm.meta);
  const repo = meta.get('source_repo');
  const sep58 = meta.get('source_uri') ?? meta.get('bldimg');
  out.push(
    done({
      id: 'VKS005', status: 'unknown', finding: null,
      summary: 'No circuit has been submitted for this contract.',
      evidence: [], basis: 'A project proves this by publishing `vkscope.json` with its circuit.',
      reproduce: `vkscope verify ${s.target} --manifest vkscope.json`,
    }),
    done({
      id: 'VKS008', status: 'unknown', finding: null,
      summary: 'This is a single look at the contract, so there is no history to compare with.',
      evidence: [], basis: 'Changes are found by comparing repeated observations.', reproduce,
    }),
    done({
      id: 'VKS010',
      status: repo || sep58 ? 'claimed' : 'unknown',
      finding: null,
      summary: repo
        ? `The contract names \`${repo}\` as its source. We have not verified the build.`
        : sep58 ? 'The contract includes build details for a rebuild. We have not rebuilt it.' : 'The contract does not name its source.',
      evidence: s.wasm.meta.filter(([k]) => /^(source_|bld|home_domain)/.test(k)).map(([label, value]) => ({ label, value })),
      basis: 'Read from the metadata in the Wasm (SEP-55 and SEP-58).',
      reproduce: repo?.startsWith('github:') ? `gh attestation verify contract.wasm --repo ${repo.slice(7)}` : reproduce,
    }),
  ); // prettier-ignore
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function honkPrivacy(s: Subject, reproduce: string): Draft {
  const base = { id: 'VKS011' as const, reproduce };
  if (s.honkFlavour === 0 || s.honkFlavour === 1) {
    const zk = s.honkFlavour === 1;
    return {
      ...base,
      status: 'claimed',
      finding: zk ? 'expected' : 'notice',
      summary: zk
        ? 'The contract says it accepts only zero-knowledge proofs, which hide private inputs.'
        : 'The contract says it accepts non-zero-knowledge proofs. Private inputs are not hidden.',
      evidence: [{ label: 'Stored flavour', value: String(s.honkFlavour) }],
      basis: 'Read from storage. The key is the same for both kinds, so it cannot confirm this.',
    };
  }
  return {
    ...base,
    status: 'unknown',
    finding: null,
    summary:
      'We could not tell whether proofs hide private inputs. Early UltraHonk verifiers on Stellar accept only proofs that do not. Do not assume inputs are private.',
    evidence: s.keys.flatMap((k) =>
      k.key.system === 'ultrahonk' ? [{ label: 'Key format', value: k.key.format }] : [],
    ),
    basis: 'The key does not record which kind of proof is accepted.',
  };
}
