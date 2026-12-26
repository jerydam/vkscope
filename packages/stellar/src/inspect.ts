import { StrKey, xdr } from '@stellar/stellar-sdk';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  analyseWasm,
  describeKey,
  extractFromEntries,
  extractFromValue,
  isZkVerifier,
  makeReport,
  RISC0_KEY_HASHES,
  runChecks,
  toHex,
  type Classification,
  type Extraction,
  type FoundKey,
  type Report,
  type StoredAddress,
  type Subject,
  type WasmAnalysis,
  cleanText,
} from '@vkscope/core';
import type { Network, StellarRpc } from './rpc.js';

export class NotFoundError extends Error {
  override name = 'NotFoundError';
}

export const instanceKey = (contract: string): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: contractAddress(contract),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.fromName('persistent'),
    }),
  );
export const codeKey = (hash: Uint8Array): xdr.LedgerKey =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));

function contractAddress(contract: string): xdr.ScAddress {
  if (!StrKey.isValidContract(contract)) throw new NotFoundError('not a valid contract ID');
  return xdr.ScAddress.scAddressTypeContract(new xdr.ContractId(StrKey.decodeContract(contract)));
}

export interface ContractState {
  contract: string;
  ledger: number;
  wasm: Uint8Array;
  wasmHash: string;
  codeOwner: { contract: string; tag: string } | null;
  storage: readonly xdr.ScMapEntry[];
  /** Other persistent entries, when a full ledger scan was used. */
  persistent: { key: xdr.ScVal; val: xdr.ScVal }[] | null;
}

/** Reads a contract over RPC, following a CAP-85 reference when there is one. */
export async function readContract(rpc: StellarRpc, contract: string): Promise<ContractState> {
  const r = await rpc.getLedgerEntries([instanceKey(contract)]);
  const data = r.entries[0]?.data;
  if (data?.type !== 'contractData' || data.contractData.val.type !== 'scvContractInstance') {
    throw new NotFoundError('contract not found. It may not exist, or it may be archived');
  }
  const { executable, storage } = data.contractData.val.instance;
  let hash: Uint8Array;
  let codeOwner: ContractState['codeOwner'] = null;
  if (executable.type === 'contractExecutableStellarAsset') {
    throw new NotFoundError('this is a built-in Stellar asset contract, which has no Wasm');
  } else if (executable.type === 'contractExecutableWasm') {
    hash = executable.wasmHash.value;
  } else {
    const ref = executable.externalRef;
    const owner = addressString(ref.executableOwner);
    codeOwner = { contract: owner, tag: cleanText(ref.tag.toString()) };
    const e = await rpc.getLedgerEntries([
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: ref.executableOwner,
          key: xdr.ScVal.scvExecutableTag(ref.tag),
          durability: xdr.ContractDataDurability.fromName('persistent'),
        }),
      ),
    ]);
    const entry = e.entries[0]?.data;
    if (entry?.type !== 'contractData' || entry.contractData.val.type !== 'scvBytes') {
      throw new NotFoundError('the code reference could not be resolved');
    }
    hash = entry.contractData.val.bytes.value;
  }
  const code = (await rpc.getLedgerEntries([codeKey(hash)])).entries[0]?.data;
  if (code?.type !== 'contractCode') throw new NotFoundError('the contract code is archived');
  const wasm = code.contractCode.code;
  const wasmHash = toHex(sha256(wasm));
  if (wasmHash !== toHex(hash)) throw new Error('the RPC server returned code that does not match its hash');
  return { contract, ledger: r.latestLedger, wasm, wasmHash, codeOwner, storage: storage ?? [], persistent: null };
}

export function addressString(a: xdr.ScAddress): string {
  if (a.type === 'scAddressTypeContract') return StrKey.encodeContract(a.contractId.value);
  if (a.type === 'scAddressTypeAccount') return StrKey.encodeEd25519PublicKey(a.accountId.ed25519.value);
  return a.type;
}

/** Everything read from one contract's storage. */
export interface StorageFindings extends Extraction {
  addresses: { name: string; address: string }[];
  honkFlavour: number | null;
}

const CONTROL_NAME = /admin|owner|governor|governance|authority|operator|upgrader|timelock/i;

export function readStorage(state: Pick<ContractState, 'storage' | 'persistent'>): StorageFindings {
  const out: StorageFindings = { keys: [], rejected: [], addresses: [], honkFlavour: null };
  const seen = new Set<string>();
  const merge = (e: Extraction) => {
    for (const k of e.keys) {
      const id = `${k.hash} ${k.path}`;
      if (!seen.has(id)) out.keys.push(k);
      seen.add(id);
    }
    out.rejected.push(...e.rejected);
  };
  const lists = [
    { entries: state.storage, location: 'instance' as const },
    {
      entries: (state.persistent ?? []).map((e) => new xdr.ScMapEntry(e)),
      location: 'persistent' as const,
    },
  ];
  for (const { entries, location } of lists) {
    merge(extractFromEntries(entries, location, 'storage'));
    for (const e of entries) {
      const name = describeKey(e.key);
      merge(extractFromValue(e.val, location, name));
      if (e.val.type === 'scvAddress' && CONTROL_NAME.test(name)) {
        out.addresses.push({ name, address: addressString(e.val.address) });
      }
      const flavour = findFlavour(e.val);
      if (flavour !== null) out.honkFlavour = flavour;
    }
  }
  return out;
}

function findFlavour(v: xdr.ScVal): number | null {
  if (v.type !== 'scvMap') return null;
  for (const e of v.map ?? []) {
    if (describeKey(e.key) === 'flavour' && e.val.type === 'scvU32') return e.val.u32;
  }
  return null;
}

/** Uses keys found in storage to settle a classification that the Wasm alone left open. */
export function refine(c: Classification, keys: readonly FoundKey[]): Classification {
  const found = keys.find((k) => c.curves.includes(k.key.curve));
  if (!found) return c;
  const release = RISC0_KEY_HASHES[found.hash];
  const kind = release ? 'risc0-verifier' : found.key.system === 'groth16' ? 'groth16-verifier' : 'ultrahonk-verifier';
  if (isZkVerifier(c.kind) && !release) return { ...c, confidence: 'high' };
  const reason = `Holds a valid ${release ? `RISC Zero ${release}` : found.key.system === 'groth16' ? 'Groth16' : 'UltraHonk'} verifying key in storage`;
  return { ...c, kind, confidence: 'high', reasons: [...c.reasons.slice(0, 1), reason] };
}

/** Describes who controls an address, using only what the ledger shows. */
export async function describeControl(rpc: StellarRpc, addresses: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const accounts = [...new Set(addresses)].filter((a) => {
    if (StrKey.isValidContract(a)) out.set(a, 'a contract');
    return StrKey.isValidEd25519PublicKey(a);
  });
  if (accounts.length === 0) return out;
  const keys = accounts.map((a) =>
    xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: xdr.PublicKey.publicKeyTypeEd25519(StrKey.decodeEd25519PublicKey(a)) }),
    ),
  );
  for (const a of accounts) out.set(a, 'an account that does not exist on the ledger');
  for (const e of (await rpc.getLedgerEntries(keys)).entries) {
    if (e.data.type !== 'account') continue;
    const { accountId, signers, thresholds } = e.data.account;
    const [master, , medium] = thresholds.value as unknown as [number, number, number, number];
    out.set(
      StrKey.encodeEd25519PublicKey(accountId.ed25519.value),
      describeSigners(
        master,
        medium,
        signers.map((s) => s.weight),
      ),
    );
  }
  return out;
}

/** Soroban authorisation by an account needs its medium threshold. */
export function describeSigners(master: number, medium: number, signers: number[]): string {
  const weights = [master, ...signers].filter((w) => w > 0);
  const need = Math.max(medium, 1);
  if (weights.reduce((a, b) => a + b, 0) < need) return 'a locked account: its signers cannot reach the threshold';
  if (weights.some((w) => w >= need)) {
    return weights.length === 1
      ? 'an account with a single key'
      : `an account where one of ${weights.length} keys is enough`;
  }
  let sum = 0;
  let count = 0;
  for (const w of weights.toSorted((a, b) => b - a)) {
    sum += w;
    count++;
    if (sum >= need) break;
  }
  return `a multisig account: at least ${count} of ${weights.length} keys must sign`;
}

export function buildReport(
  network: string,
  state: ContractState,
  wasm: WasmAnalysis = analyseWasm(state.wasm),
  control: Map<string, string> = new Map(),
): Report {
  const s = readStorage(state);
  const keys = [...s.keys, ...wasm.embeddedKeys];
  const classification = refine(wasm.classification, keys);
  const addresses: StoredAddress[] = s.addresses.map((a) => ({ ...a, control: control.get(a.address) ?? null }));
  const subject: Subject = {
    target: state.contract,
    network,
    wasm: { ...wasm, classification },
    wasmHash: state.wasmHash,
    codeOwner: state.codeOwner,
    keys,
    rejected: s.rejected,
    storageRead: true,
    persistentRead: state.persistent !== null,
    addresses,
    honkFlavour: s.honkFlavour,
  };
  return makeReport({
    network,
    contract: state.contract,
    wasmHash: state.wasmHash,
    ledger: state.ledger,
    classification,
    keys: keys.map((k) => ({
      hash: k.hash,
      system: k.key.system,
      curve: k.key.curve,
      location: k.location,
      path: k.path,
      publicInputs: k.key.system === 'groth16' ? k.key.ic.length - 1 : k.key.publicInputs,
    })),
    checks: runChecks(subject),
  });
}

export async function inspectContract(rpc: StellarRpc, network: Network, contract: string): Promise<Report> {
  const state = await readContract(rpc, contract);
  const { addresses } = readStorage(state);
  const control = await describeControl(
    rpc,
    addresses.map((a) => a.address),
  );
  return buildReport(network, state, undefined, control);
}
