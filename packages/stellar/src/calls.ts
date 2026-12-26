import { zstdDecompressSync } from 'node:zlib';
import { StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { cleanText, extractFromValue, toHex, type FoundKey } from '@vkscope/core';
import { addressString } from './inspect.js';
import type { Network } from './rpc.js';

/** The public ledger files that the Stellar Development Foundation publishes in the AWS Open Data programme. */
export const LAKE: Partial<Record<Network, string>> = {
  mainnet: 'https://aws-public-blockchain.s3.us-east-2.amazonaws.com/v1.1/stellar/ledgers/pubnet/',
};
const PARTITION = 64_000;
const MAX_LEDGER_BYTES = 256 * 1024 * 1024;

export interface ObservedCall {
  ledger: number;
  transaction: string;
  /** The contract and function that the transaction invoked. */
  entry: string;
  fn: string;
  /** The watched contract that the transaction loaded. Equal to `entry` for a direct call. */
  verifier: string;
  /** Verifying keys found in the arguments of a direct call. */
  keys: FoundKey[];
}

const reversed = (n: number) => (0xffffffff - n).toString(16).toUpperCase().padStart(8, '0');
export function ledgerFile(sequence: number): string {
  const start = Math.floor(sequence / PARTITION) * PARTITION;
  return `${reversed(start)}--${start}-${start + PARTITION - 1}/${reversed(sequence)}--${sequence}.xdr.zst`;
}

/** Finds successful transactions that loaded one of the given contracts. `raw` is a decompressed ledger file. */
export function findCalls(raw: Buffer, targets: ReadonlyMap<string, Uint8Array>, passphrase: string): ObservedCall[] {
  // Parsing is slow and few ledgers matter, so look for the raw IDs first.
  const present = [...targets].filter(([, id]) => raw.indexOf(id) >= 0).map(([contract]) => contract);
  if (present.length === 0) return [];
  // A batch is its first and last ledger, then a list of ledgers. These files hold one each.
  if (raw.readUInt32BE(8) !== 1) throw new Error('unexpected ledger batch');
  const meta = xdr.LedgerCloseMeta.fromXdr(raw.subarray(12));
  if (meta.type === 'v0') throw new Error('unexpected ledger version');
  const body = meta.type === 'v1' ? meta.v1 : meta.v2;
  const ledger = body.ledgerHeader.header.ledgerSeq;
  const succeeded = new Set<string>();
  for (const t of body.txProcessing) {
    const { type } = t.result.result.result;
    if (type === 'txSuccess' || type === 'txFeeBumpInnerSuccess') succeeded.add(toHex(t.result.transactionHash.value));
  }
  const out: ObservedCall[] = [];
  for (const envelope of envelopes(body.txSet)) {
    const tx = envelope.type === 'envelopeTypeTxFeeBump' ? envelope.feeBump.tx.innerTx.v1.tx : envelope.type === 'envelopeTypeTx' ? envelope.v1.tx : null; // prettier-ignore
    if (!tx || tx.ext.type !== 'sorobanData') continue;
    const { footprint } = tx.ext.sorobanData.resources;
    const loaded = new Set(
      [...footprint.readOnly, ...footprint.readWrite].flatMap((k) =>
        k.type === 'contractData' && k.contractData.key.type === 'scvLedgerKeyContractInstance'
          ? [addressString(k.contractData.contract)]
          : [],
      ),
    );
    const hits = present.filter((c) => loaded.has(c));
    const op = tx.operations[0]?.body;
    if (hits.length === 0 || op?.type !== 'invokeHostFunction') continue;
    const { hostFunction } = op.invokeHostFunctionOp;
    if (hostFunction.type !== 'hostFunctionTypeInvokeContract') continue;
    const hash = toHex(TransactionBuilder.fromXDR(envelope.toXdr('base64'), passphrase).hash());
    if (!succeeded.has(hash)) continue;
    const { contractAddress, functionName, args } = hostFunction.invokeContract;
    const entry = addressString(contractAddress);
    for (const verifier of hits) {
      const keys =
        verifier === entry
          ? args.flatMap((a, i) => extractFromValue(a, 'call-argument', `argument ${i + 1}`).keys)
          : [];
      out.push({ ledger, transaction: hash, entry, fn: cleanText(functionName.toString()), verifier, keys });
    }
  }
  return out;
}

function envelopes(set: xdr.GeneralizedTransactionSet): xdr.TransactionEnvelope[] {
  return set.v1TxSet.phases.flatMap((p) =>
    p.type === 'v0Components'
      ? p.v0Components.flatMap((c) => c.txsMaybeDiscountedFee.txs)
      : p.parallelTxsComponent.executionStages.flatMap((stage) => stage.flat()),
  );
}

/** Reads a range of ledgers, several at once. Any ledger that cannot be read stops the scan with an error. */
export async function scanCalls(
  network: Network,
  passphrase: string,
  contracts: readonly string[],
  from: number,
  to: number,
  options: { parallel?: number; fetch?: typeof fetch; base?: string } = {},
): Promise<ObservedCall[]> {
  const base = options.base ?? LAKE[network];
  if (!base) throw new Error(`there is no public ledger lake for ${network}`);
  const get = options.fetch ?? fetch;
  const targets = new Map(contracts.map((c) => [c, StrKey.decodeContract(c)]));
  const out: ObservedCall[] = [];
  let next = from;
  await Promise.all(
    Array.from({ length: options.parallel ?? 16 }, async () => {
      while (next <= to) {
        const sequence = next++;
        for (let attempt = 1; ; attempt++) {
          try {
            const r = await get(base + ledgerFile(sequence), { signal: AbortSignal.timeout(30_000) });
            if (!r.ok) throw new Error(`ledger ${sequence} returned ${r.status}`);
            const raw = zstdDecompressSync(Buffer.from(await r.arrayBuffer()), { maxOutputLength: MAX_LEDGER_BYTES });
            out.push(...findCalls(raw, targets, passphrase));
            break;
          } catch (e) {
            if (attempt === 4) {
              next = Infinity;
              throw e;
            }
            await new Promise((done) => setTimeout(done, 500 * 2 ** attempt));
          }
        }
      }
    }),
  );
  return out.sort((a, b) => a.ledger - b.ledger || a.transaction.localeCompare(b.transaction));
}
