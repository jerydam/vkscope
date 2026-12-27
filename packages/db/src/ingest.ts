import { hasCritical, publicReport, type Report } from '@vkscope/core';
import type { Census, CensusRow } from '@vkscope/stellar';
import { transaction, type Db, type Queryable } from './connect.js';
import { enqueue } from './queue.js';

export interface Observation extends CensusRow {
  /** How the report was made. A census lists persistent storage, and an RPC read cannot. */
  source: 'census' | 'rpc';
  /** When the data was read. Now, unless it comes from a file. */
  checkedAt?: string;
}

export type EventKind = 'first-seen' | 'key' | 'code' | 'control' | 'archival';

interface Snapshot {
  keys: string[];
  code: string;
  control: string[];
  archival: string;
}

/** Addresses the report names as possible controllers, from the evidence of VKS006 and VKS007. */
export const controllers = (r: Report): string[] =>
  [
    ...new Set(
      r.checks
        .filter((c) => c.id === 'VKS006' || c.id === 'VKS007')
        .flatMap((c) => c.evidence.flatMap((e) => e.value.match(/\b[CG][A-Z2-7]{55}\b/g) ?? [])),
    ),
  ].sort();

const keysIn = (r: Report, locations: string[]) =>
  [...new Set(r.keys.filter((k) => locations.includes(k.location)).map((k) => k.hash))].sort();

/**
 * Saves one look at a contract and adds what changed to its history. Changes are found by comparing with the
 * last full report, which is kept apart from the public one when it is under review.
 */
export async function saveObservation(q: Queryable, o: Observation): Promise<EventKind[]> {
  const r = o.report;
  const { network, contract } = r;
  if (!contract || r.ledger === null) throw new Error('a report needs a contract and a ledger');
  const old = (
    await q.query<{ report: Report; checked_ledger: number; archival: string; hidden: boolean }>(
      `select case when c.under_review then v.report else c.report end as report, c.checked_ledger, c.archival, c.under_review as hidden
         from public.contracts c
         left join lateral (select report from private.reviews v
           where v.network = c.network and v.contract_id = c.id and v.source = 'ledger') v on true
        where c.network = $1 and c.id = $2 for update of c`,
      [network, contract],
    )
  ).rows[0];
  // An older snapshot must never overwrite a newer one.
  if (old && old.checked_ledger >= r.ledger) return [];

  const cleared = await isCleared(q, r);
  const withheld = network === 'mainnet' && hasCritical(r) && !cleared;
  if (withheld) {
    await q.query(
      `insert into private.reviews (network, contract_id, source, report) values ($1, $2, 'ledger', $3)
       on conflict (network, contract_id, source) do update set report = excluded.report, state = 'pending', cleared_at = null`,
      [network, contract, JSON.stringify(r)],
    );
    await enqueue(q, 'notify-review', { network, contract }, { dedupe: `review:${network}:${contract}:${r.ledger}` });
  } else if (old) {
    await q.query(
      `delete from private.reviews where network = $1 and contract_id = $2 and source = 'ledger' and state = 'pending'`,
      [network, contract],
    );
  }

  // RPC cannot list persistent storage. Keys a census found there are kept, not reported as removed.
  const report = o.source === 'rpc' && old ? keepPersistent(r, old.report) : r;
  const shown = publicReport(report, !withheld);
  const repo = r.checks.find((c) => c.id === 'VKS010')?.evidence.find((e) => e.label === 'source_repo')?.value ?? null;
  await q.query(
    `insert into public.contracts (network, id, kind, confidence, archival, wasm_hash, source_repo, report, under_review,
        stored_links, last_modified_ledger, checked_ledger, checked_at)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      on conflict (network, id) do update set kind = excluded.kind, confidence = excluded.confidence,
        archival = excluded.archival, wasm_hash = excluded.wasm_hash, source_repo = excluded.source_repo,
        report = excluded.report, under_review = excluded.under_review, stored_links = excluded.stored_links,
        last_modified_ledger = excluded.last_modified_ledger, checked_ledger = excluded.checked_ledger, checked_at = excluded.checked_at`,
    [network, contract, r.classification.kind, r.classification.confidence, o.archival, r.wasmHash, repo,
      JSON.stringify(shown), withheld, o.storedLinks, o.lastModified, r.ledger, o.checkedAt ?? new Date().toISOString()], // prettier-ignore
  );
  await q.query('delete from public.contract_keys where network = $1 and contract_id = $2', [network, contract]);
  if (!withheld) {
    for (const k of report.keys) {
      await q.query(`insert into public.contract_keys values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict do nothing`, [
        network,
        contract,
        k.hash,
        k.system,
        k.curve,
        k.location,
        k.path,
        k.publicInputs,
      ]);
    }
  }

  const now = snapshot(report, o.archival);
  const events: { kind: EventKind; before: unknown; after: unknown; to: number }[] = [];
  if (!old) {
    events.push({ kind: 'first-seen', before: null, after: withheld ? { withheld: true } : now, to: r.ledger });
  } else {
    const was = snapshot(old.report, old.archival);
    // Key, code and control all live in the instance entry, so its last write bounds the change.
    const from = old.checked_ledger + 1;
    const written = o.lastModified >= from && o.lastModified <= r.ledger ? o.lastModified : r.ledger;
    for (const [kind, field, to] of [
      ['key', 'keys', written],
      ['code', 'code', written],
      ['control', 'control', written],
      ['archival', 'archival', r.ledger],
    ] as const) {
      if (JSON.stringify(was[field]) === JSON.stringify(now[field])) continue;
      // The old value stays hidden too: after a fix, it would still point to what was wrong.
      const show = (hidden: boolean, value: unknown) => (hidden && kind !== 'archival' ? { withheld: true } : value);
      events.push({ kind, before: show(old.hidden, was[field]), after: show(withheld, now[field]), to });
    }
  }
  for (const e of events) {
    const { rows } = await q.query<{ id: number }>(
      `insert into public.events (network, contract_id, kind, before, after, from_ledger, to_ledger)
        values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [network, contract, e.kind, JSON.stringify(e.before), JSON.stringify(e.after),
        old ? old.checked_ledger + 1 : Math.min(o.lastModified, e.to), e.to], // prettier-ignore
    );
    if (old) await enqueue(q, 'fan-out', { eventId: rows[0]!.id }, { dedupe: `event:${rows[0]!.id}` });
  }
  return events.map((e) => e.kind);
}

async function isCleared(q: Queryable, r: Report): Promise<boolean> {
  const { rows } = await q.query<{ report: Report }>(
    `select report from private.reviews where network = $1 and contract_id = $2 and source = 'ledger' and state = 'cleared'`,
    [r.network, r.contract],
  );
  // A review covers the keys that were reviewed, not ones that appear later.
  return rows[0] !== undefined && critical(rows[0].report) === critical(r);
}
const critical = (r: Report) =>
  JSON.stringify(r.checks.filter((c) => c.finding === 'critical').map((c) => [c.id, c.keyHash]).sort()); // prettier-ignore

const snapshot = (r: Report, archival: string): Snapshot => ({
  keys: keysIn(r, ['instance', 'persistent', 'wasm-data', 'call-argument']),
  code: r.wasmHash,
  control: controllers(r),
  archival,
});

function keepPersistent(now: Report, before: Report): Report {
  const kept = before.keys.filter((k) => k.location === 'persistent');
  if (kept.length === 0 || now.wasmHash !== before.wasmHash) return now;
  const hashes = new Set(kept.map((k) => k.hash));
  const checks = before.checks.filter((c) => c.keyHash && hashes.has(c.keyHash));
  const replaced = new Set(checks.map((c) => c.id));
  return {
    ...now,
    classification: before.classification,
    keys: [...now.keys, ...kept],
    checks: [...now.checks.filter((c) => c.keyHash || !replaced.has(c.id)), ...checks].sort((a, b) =>
      a.id.localeCompare(b.id),
    ),
  };
}

/** Saves a whole census. Withheld rows of a public census file are skipped, because they say nothing. */
export async function importCensus(db: Db, c: Census): Promise<number> {
  let changed = 0;
  const rows = c.rows.filter((r) => !('underReview' in r.report));
  for (let i = 0; i < rows.length; i += 200) {
    changed += await transaction(db, async (q) => {
      let n = 0;
      for (const row of rows.slice(i, i + 200))
        n += (await saveObservation(q, { ...row, source: 'census', checkedAt: c.takenAt })).length;
      return n;
    });
  }
  await db.query(
    'insert into public.census_runs (network, ledger, coverage, finished_at) values ($1, $2, $3, $4) on conflict do nothing',
    [c.network, c.ledger, JSON.stringify(c.coverage), c.takenAt],
  );
  return changed;
}
