import { toHex, type Report } from '@vkscope/core';
import { saveObservation, transaction, type Db, type EventKind } from '@vkscope/db';
import {
  codeKey,
  instanceKey,
  inspectContract,
  type LedgerEntry,
  type Network,
  type StellarRpc,
} from '@vkscope/stellar';

interface Known {
  id: string;
  archival: 'live' | 'archived';
  wasm_hash: string;
  last_modified_ledger: number;
  checked_ledger: number;
  stored_links: string[];
}

const byKey = (entries: LedgerEntry[]) => new Map(entries.map((e) => [e.key, e]));

/**
 * Looks at every verifier we know, and every contract someone watches. Only contracts whose entry was written
 * since the last look are read in full. Any RPC failure throws before anything is saved, so an outage or an
 * incomplete answer is never recorded as a change.
 */
export async function pollContracts(
  db: Db,
  rpc: StellarRpc,
  network: Network,
): Promise<{ checked: number; changed: number }> {
  const { rows } = await db.query<Known>(
    `select id, archival, wasm_hash, last_modified_ledger, checked_ledger, stored_links from vkscope.contracts c
      where network = $1 and (kind in ('groth16-verifier', 'ultrahonk-verifier', 'risc0-verifier', 'verifier-caller')
        or exists (select 1 from vkscope.watches w where w.network = c.network and w.contract_id = c.id)) order by id`,
    [network],
  );
  let changed = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const batch = rows.slice(i, i + 200);
    const keys = [...batch.map((c) => instanceKey(c.id)), ...new Set(batch.map((c) => c.wasm_hash))].map((k) =>
      typeof k === 'string' ? codeKey(Buffer.from(k, 'hex')) : k,
    );
    const read = await rpc.getLedgerEntries(keys);
    let entries = byKey(read.entries);
    // A node that misses an entry once may only be behind. Ask again before believing it.
    const missing = keys.filter((k) => !entries.has(k.toXdr('base64')));
    if (missing.length > 0) entries = new Map([...entries, ...byKey((await rpc.getLedgerEntries(missing)).entries)]);
    const live = (e: LedgerEntry | undefined) => e !== undefined && (e.liveUntil ?? Infinity) >= read.latestLedger;

    const same: string[] = [];
    for (const c of batch) {
      if (read.latestLedger <= c.checked_ledger) continue;
      const instance = entries.get(instanceKey(c.id).toXdr('base64'));
      const v = instance?.data.type === 'contractData' ? instance.data.contractData.val : null;
      const executable = v?.type === 'scvContractInstance' ? v.instance.executable : null;
      const direct = executable?.type === 'contractExecutableWasm';
      const sameCode = direct && toHex(executable.wasmHash.value) === c.wasm_hash;
      if (
        !live(instance) ||
        (sameCode && !live(entries.get(codeKey(Buffer.from(c.wasm_hash, 'hex')).toXdr('base64'))))
      ) {
        if (c.archival === 'archived') same.push(c.id);
        else changed += (await saveArchived(db, network, c, read.latestLedger)).length;
        continue;
      }
      if (sameCode && c.archival === 'live' && instance!.lastModified <= c.last_modified_ledger) {
        same.push(c.id);
        continue;
      }
      // Changed, restored, or its code is chosen by another contract and can change without this entry changing.
      const report = await inspectContract(rpc, network, c.id);
      const events = await transaction(db, (q) =>
        saveObservation(q, {
          report,
          archival: 'live',
          lastModified: instance!.lastModified,
          storedLinks: c.stored_links,
          source: 'rpc',
        }),
      );
      changed += events.length;
    }
    // The report says which ledger it was read at, so that moves with it.
    await db.query(
      `update vkscope.contracts set checked_ledger = $3, checked_at = now(),
          report = case when under_review then report else jsonb_set(report, '{ledger}', to_jsonb($3::bigint)) end
        where network = $1 and id = any($2) and checked_ledger < $3`,
      [network, same, read.latestLedger],
    );
  }
  return { checked: rows.length, changed };
}

/** The entry has expired. What it held stays as it was, so the last full report is kept. */
async function saveArchived(db: Db, network: Network, c: Known, ledger: number): Promise<EventKind[]> {
  return transaction(db, async (q) => {
    const { rows } = await q.query<{ report: Report }>(
      `select case when c.under_review then v.report else c.report end as report from vkscope.contracts c
        left join vkscope_private.reviews v on v.network = c.network and v.contract_id = c.id and v.source = 'ledger'
        where c.network = $1 and c.id = $2`,
      [network, c.id],
    );
    const report = { ...rows[0]!.report, ledger };
    return saveObservation(q, {
      report,
      archival: 'archived',
      lastModified: c.last_modified_ledger,
      storedLinks: c.stored_links,
      source: 'rpc',
    });
  });
}
