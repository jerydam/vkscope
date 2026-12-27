import { statSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { StrKey, xdr } from '@stellar/stellar-sdk';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  analyseWasm,
  cleanText,
  fromHex,
  hasCritical,
  publicReport,
  toHex,
  type Report,
  type WasmAnalysis,
} from '@vkscope/core';
import { newest, newestData, scanArchive } from './archive.js';
import { addressString, buildReport, codeKey, instanceKey } from './inspect.js';
import { runPool } from './pool.js';
import type { Network } from './rpc.js';

export type Archival = 'live' | 'archived';

export interface CensusRow {
  report: Report;
  /** Archived when the contract instance or its code has expired. It can be restored by anyone. */
  archival: Archival;
  /** Ledger in which the instance was last written. The creation ledger is not in the current state. */
  lastModified: number;
  /** Contracts named in this contract's storage that are in the census. Inferred: a stored address is not a call. */
  storedLinks: string[];
}

export interface Census {
  network: Network;
  ledger: number;
  /** When the archive state was fetched. The ledger closed shortly before. */
  takenAt: string;
  coverage: {
    records: number;
    wasmHashes: number;
    wasmArchived: number;
    wasmUnreadable: { hash: string; reason: string }[];
    contracts: number;
    assetContracts: number;
    /** CAP-85 contracts, whose code is chosen by another contract. */
    referencedCode: number;
    /** Contracts whose code, or the reference to it, is in neither bucket list. */
    codeMissing: number;
    /** Candidates that could not be analysed. They are missing from `rows`. */
    contractsFailed: { contract: string; reason: string }[];
  };
  rows: CensusRow[];
  /** Candidate code that no contract uses. */
  unusedHashes: { hash: string; kind: string; archived: boolean }[];
}

const keyHash = (k: xdr.LedgerKey): string => toHex(sha256(k.toXdr()));

async function classifyAll(dir: string, hashes: string[], workers: number) {
  const jobs: { dir: string; hashes: string[] }[] = [];
  for (let i = 0; i < hashes.length; i += 250) jobs.push({ dir, hashes: hashes.slice(i, i + 250) });
  const results = await runPool<(typeof jobs)[number], { kinds: [string, string][]; failed: [string, string][] }>(
    new URL('./classify-worker.js', import.meta.url),
    jobs,
    workers,
  );
  return {
    kinds: new Map(results.flatMap((r) => r.kinds)),
    failed: results.flatMap((r) => r.failed.map(([hash, reason]) => ({ hash, reason }))),
  };
}

/** The newest code entries and contract instances. Returns no scan results, which are large. */
async function readContracts(dir: string, codeDir: string, passphrase: string, workers: number) {
  const { state, live, hot } = await scanArchive(dir, { codeDir, instances: true }, workers);
  if (state.networkPassphrase !== passphrase) throw new Error('the archive is for a different network');
  const lists = <K extends 'code' | 'instances' | 'tags'>(k: K) =>
    [live.map((b) => b[k]), hot.map((b) => b[k])] as const;
  return {
    ledger: state.currentLedger,
    records: [...live, ...hot].reduce((n, b) => n + b.records, 0),
    code: newest(
      ...lists('code'),
      (c) => c[0],
      (c) => c[2],
    ),
    tags: newest(
      ...lists('tags'),
      (c) => c[0],
      (c) => c[1] === '',
    ),
    instances: newest(
      ...lists('instances'),
      (c) => c[0],
      (c) => c[1] === '',
    ),
  };
}

/** Follows a CAP-85 reference to the code hash its owner has stored. */
function resolveTag(
  tags: Map<string, { value: [string, string] }>,
  owner: string,
  tag: Parameters<typeof xdr.ScVal.scvExecutableTag>[0],
): string | null {
  if (!StrKey.isValidContract(owner)) return null;
  const id = toHex(StrKey.decodeContract(owner)) + toHex(xdr.ScVal.scvExecutableTag(tag).toXdr());
  const found = tags.get(id);
  if (!found) return null;
  const v = xdr.ScVal.fromXdr(found.value[1], 'base64');
  return v.type === 'scvBytes' && v.bytes.value.length === 32 ? toHex(v.bytes.value) : null;
}

function parseInstance(id: string, value: string): xdr.ScContractInstance {
  const v = xdr.ScVal.fromXdr(value, 'base64');
  if (v.type !== 'scvContractInstance') throw new Error(`contract ${id} has no instance value`);
  return v.instance;
}

/** Builds a census from a downloaded history archive snapshot. Reads the full ledger state twice. */
export async function runCensus(
  network: Network,
  passphrase: string,
  dir: string,
  options: { workers?: number; log?: (line: string) => void } = {},
): Promise<Census> {
  const { workers = 4, log = () => undefined } = options;
  const codeDir = join(dir, 'code');
  const { ledger, records, code, instances, tags } = await readContracts(dir, codeDir, passphrase, workers);
  const contracts = instances.size;
  log(`ledger ${ledger}: ${code.size} code entries, ${instances.size} contracts`);

  const { kinds, failed } = await classifyAll(codeDir, [...code.keys()], workers);
  log(`${kinds.size} code entries use relevant host functions`);

  let assetContracts = 0;
  let referencedCode = 0;
  let codeMissing = 0;
  const used = new Set<string>();
  const candidates: {
    id: string;
    hash: string;
    codeOwner: { contract: string; tag: string } | null;
    /** Kept encoded, because decoded storage takes far more memory. */
    instance: string;
    modified: number;
    evicted: boolean;
  }[] = [];
  for (const [id, { value, evicted }] of instances) {
    const e = parseInstance(id, value[1]).executable;
    if (e.type === 'contractExecutableStellarAsset') {
      assetContracts++;
      continue;
    }
    let hash: string | null;
    let codeOwner: { contract: string; tag: string } | null = null;
    if (e.type === 'contractExecutableWasm') hash = toHex(e.wasmHash.value);
    else {
      referencedCode++;
      const { executableOwner, tag } = e.externalRef;
      codeOwner = { contract: addressString(executableOwner), tag: cleanText(tag.toString()) };
      hash = resolveTag(tags, codeOwner.contract, tag);
    }
    if (!hash || !code.has(hash)) codeMissing++;
    else if (kinds.has(hash)) {
      used.add(hash);
      candidates.push({ id, hash, codeOwner, instance: value[1], modified: value[2], evicted });
    }
  }

  instances.clear();

  const ttlOf = new Map<string, string>();
  for (const c of candidates) {
    ttlOf.set(c.id, keyHash(instanceKey(StrKey.encodeContract(fromHex(c.id)))));
    ttlOf.set(c.hash, keyHash(codeKey(fromHex(c.hash))));
  }
  log(`second pass for ${candidates.length} contracts`);
  const second = await scanArchive(
    dir,
    { contracts: candidates.map((c) => c.id), ttlKeys: [...new Set(ttlOf.values())] },
    workers,
  );
  const ttl = new Map<string, number>();
  for (const b of second.live) for (const [k, until] of b.ttl) if (!ttl.has(k)) ttl.set(k, until);
  const persistent = readPersistent(newestData(second.live, second.hot));

  const analyses = new Map<string, WasmAnalysis>();
  const analysis = (hash: string): WasmAnalysis => {
    let a = analyses.get(hash);
    if (!a) analyses.set(hash, (a = analyseWasm(new Uint8Array(readFileSync(join(codeDir, `${hash}.wasm`))))));
    return a;
  };
  const known = new Set(candidates.map((c) => StrKey.encodeContract(fromHex(c.id))));
  const expired = (key: string) => (ttl.get(ttlOf.get(key)!) ?? 0) < ledger;
  const toRow = (c: (typeof candidates)[number]): CensusRow => {
    const contract = StrKey.encodeContract(fromHex(c.id));
    const storage = parseInstance(c.id, c.instance).storage ?? [];
    const entries = persistent.get(c.id) ?? [];
    const report = buildReport(
      network,
      {
        contract,
        ledger,
        wasm: new Uint8Array(),
        wasmHash: c.hash,
        codeOwner: c.codeOwner,
        storage,
        persistent: entries,
      },
      analysis(c.hash),
    );
    const links = new Set<string>();
    for (const e of [...storage, ...entries]) collectContracts(e.val, links);
    links.delete(contract);
    return {
      report,
      archival: c.evicted || code.get(c.hash)!.evicted || expired(c.id) || expired(c.hash) ? 'archived' : 'live',
      lastModified: c.modified,
      storedLinks: [...links].filter((l) => known.has(l)).sort(),
    };
  };
  const rows: CensusRow[] = [];
  const contractsFailed: Census['coverage']['contractsFailed'] = [];
  for (const c of candidates) {
    try {
      rows.push(toRow(c));
    } catch (e) {
      // One contract must not stop a census, but a failure is never dropped silently.
      contractsFailed.push({ contract: StrKey.encodeContract(fromHex(c.id)), reason: String(e) });
    }
  }
  return {
    network,
    ledger,
    takenAt: statSync(join(dir, 'has.json')).mtime.toISOString(),
    coverage: {
      records,
      wasmHashes: code.size,
      wasmArchived: [...code.values()].filter((c) => c.evicted).length,
      wasmUnreadable: failed,
      contracts,
      assetContracts,
      referencedCode,
      codeMissing,
      contractsFailed,
    },
    rows: rows.sort((a, b) => b.lastModified - a.lastModified),
    unusedHashes: [...kinds]
      .filter(([h]) => !used.has(h))
      .map(([hash, kind]) => ({ hash, kind, archived: code.get(hash)!.evicted })),
  };
}

type Entry = { key: xdr.ScVal; val: xdr.ScVal };

function readPersistent(entries: string[]): Map<string, Entry[]> {
  const out = new Map<string, Entry[]>();
  for (const b64 of entries) {
    // The scanner leaves out the entry's 4-byte ext.
    const e = xdr.ContractDataEntry.fromXdr(Buffer.concat([Buffer.alloc(4), Buffer.from(b64, 'base64')]));
    if (e.durability.name !== 'persistent' || e.contract.type !== 'scAddressTypeContract') continue;
    const id = toHex(e.contract.contractId.value);
    let list = out.get(id);
    if (!list) out.set(id, (list = []));
    list.push({ key: e.key, val: e.val });
  }
  return out;
}

/** Collects contract addresses, to a small depth because values are untrusted. */
function collectContracts(v: xdr.ScVal, out: Set<string>, depth = 0): void {
  if (depth > 4) return;
  if (v.type === 'scvAddress' && v.address.type === 'scAddressTypeContract') out.add(addressString(v.address));
  else if (v.type === 'scvVec') for (const x of v.vec ?? []) collectContracts(x, out, depth + 1);
  else if (v.type === 'scvMap') for (const x of v.map ?? []) collectContracts(x.val, out, depth + 1);
}

/** Splits a census into what may be published and what needs private review first. */
export function splitCensus(c: Census): { open: unknown; review: CensusRow[] } {
  const review = c.network === 'mainnet' ? c.rows.filter((r) => hasCritical(r.report)) : [];
  const open = {
    ...c,
    rows: c.rows.map((r) => (review.includes(r) ? { report: publicReport(r.report, false) } : r)),
  };
  return { open, review };
}
