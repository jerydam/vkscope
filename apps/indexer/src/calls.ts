import type { Db } from '@vkscope/db';
import { transaction } from '@vkscope/db';
import { NETWORKS, scanCalls, type Network } from '@vkscope/stellar';

const BATCH = 500;

/** Follows the public ledger files and counts calls that reach a verifier. Starts at the last census. */
export async function observeCalls(
  db: Db,
  network: Network,
  options: { latest: number; budget?: number; fetch?: typeof fetch; base?: string },
): Promise<{ from: number; to: number; calls: number } | null> {
  const name = `calls:${network}`;
  const cursor = (
    await db.query<{ ledger: number }>('select ledger from vkscope_private.cursors where name = $1', [name])
  ).rows[0];
  const start = cursor?.ledger ?? (await db.query<{ ledger: number | null }>('select max(ledger) as ledger from vkscope.census_runs where network = $1', [network])).rows[0]!.ledger; // prettier-ignore
  if (start === null) return null;
  const end = Math.min(options.latest, start + (options.budget ?? 20_000));
  const verifiers = (
    await db.query<{ id: string }>(
      `select id from vkscope.contracts where network = $1 and archival = 'live' and kind in ('groth16-verifier', 'ultrahonk-verifier', 'risc0-verifier')`,
      [network],
    )
  ).rows.map((r) => r.id);
  let calls = 0;
  for (let from = start + 1; from <= end; from += BATCH) {
    const to = Math.min(end, from + BATCH - 1);
    const found = await scanCalls(network, NETWORKS[network].passphrase, verifiers, from, to, options);
    calls += found.length;
    // Counts and cursor move together, so a restart neither skips nor counts twice.
    await transaction(db, async (q) => {
      for (const c of found) {
        await q.query(
          `insert into vkscope.observed_calls as o values ($1, $2, $3, 1, $4, $4, $5, $6)
            on conflict (network, verifier, entry) do update set calls = o.calls + 1, last_ledger = excluded.last_ledger,
              last_transaction = excluded.last_transaction,
              key_hashes = (select coalesce(array_agg(h order by n), '{}') from (select h, min(n) n
                from unnest(excluded.key_hashes || o.key_hashes) with ordinality u(h, n) group by h order by 2 limit 20) x)`,
          [network, c.entry, c.verifier, c.ledger, c.transaction, c.keys.map((k) => k.hash)],
        );
      }
      await q.query(
        `insert into vkscope_private.cursors values ($1, $2) on conflict (name) do update set ledger = excluded.ledger, updated_at = now()`,
        [name, to],
      );
    });
  }
  return { from: start + 1, to: end, calls };
}
