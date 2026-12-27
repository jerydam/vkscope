import { applyRebuild, CHECKS, type RebuildResult, type Report } from '@vkscope/core';
import type { Db, Queryable } from './connect.js';

export interface EventRow {
  id: number;
  kind: string;
  before: unknown;
  after: unknown;
  from_ledger: number;
  to_ledger: number;
  created_at: Date;
}

/** Fills in VKS008 from our own history. */
export function applyHistory(report: Report, events: Pick<EventRow, 'kind' | 'from_ledger' | 'to_ledger'>[]): Report {
  const first = events.find((e) => e.kind === 'first-seen');
  if (!first || report.ledger === null) return report;
  const changes = events.filter((e) => ['key', 'code', 'control'].includes(e.kind));
  const from = first.to_ledger;
  if (changes.length === 0 && from === report.ledger) return report;
  const kinds = [
    ...new Set(changes.map((e) => ({ key: 'key', code: 'code', control: 'controlling addresses' })[e.kind])),
  ];
  return {
    ...report,
    checks: report.checks.map((c) =>
      c.id !== 'VKS008'
        ? c
        : {
            ...c,
            title: CHECKS.VKS008,
            status: 'proven',
            finding: changes.length > 0 ? 'notice' : 'expected',
            summary:
              changes.length > 0
                ? `We saw ${changes.length} change${changes.length === 1 ? '' : 's'} (${kinds.join(', ')}) since ledger ${from}.`
                : `The key, code and controlling addresses were the same each time we looked, from ledger ${from} to ${report.ledger}.`,
            evidence: changes.map((e) => ({ label: e.kind, value: `ledgers ${e.from_ledger} to ${e.to_ledger}` })),
            basis:
              'We compare each reading with the last one. A change that was undone between two readings would be missed.',
          },
    ),
  };
}

export interface ContractView {
  report: Report;
  archival: 'live' | 'archived';
  checkedAt: Date;
  events: EventRow[];
}

/**
 * The public report of a contract: ledger data, our history and the newest circuit that matched. Anyone can submit
 * a circuit, so one that does not match is listed with the submissions and never changes the report.
 */
export async function loadPublicReport(
  db: Db | Queryable,
  network: string,
  id: string,
): Promise<ContractView | { underReview: true; archival: string; checkedAt: Date } | null> {
  const { rows } = await db.query<{
    report: Report;
    under_review: boolean;
    archival: 'live' | 'archived';
    checked_at: Date;
  }>('select report, under_review, archival, checked_at from vkscope.contracts where network = $1 and id = $2', [
    network,
    id,
  ]);
  const c = rows[0];
  if (!c) return null;
  if (c.under_review) return { underReview: true, archival: c.archival, checkedAt: c.checked_at };
  const events = (
    await db.query<EventRow>('select * from vkscope.events where network = $1 and contract_id = $2 order by id', [
      network,
      id,
    ])
  ).rows;
  let report = applyHistory(c.report, events);
  const done = await db.query<{ result: RebuildResult }>(
    `select result from vkscope.submissions where network = $1 and contract_id = $2 and status = 'done' and not withheld
      order by created_at desc limit 20`,
    [network, id],
  );
  for (const { result } of done.rows) {
    const merged = applyRebuild(report, result);
    if (matches(merged)) {
      report = merged;
      break;
    }
  }
  return { report, archival: c.archival, checkedAt: c.checked_at, events };
}

export const matches = (r: Report): boolean =>
  r.checks.some(
    (c) => c.id === 'VKS005' && c.status === 'proven' && c.finding !== 'mismatch' && c.finding !== 'critical',
  );
