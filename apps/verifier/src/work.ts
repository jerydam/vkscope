import { applyRebuild, hasCritical, parseManifest, type RebuildResult, type Report } from '@vkscope/core';
import { enqueue, fail, finish, take, transaction, type Db } from '@vkscope/db';
import { rebuild } from '@vkscope/rebuild';

const LOCK_SECONDS = 3600;
/** Kept short enough to show on a page. The end of a log holds the error. */
const MAX_LOG = 20_000;

/** Runs one submitted build. Returns false when nothing is waiting. */
export async function runOne(db: Db, options: { tools: string; build?: typeof rebuild }): Promise<boolean> {
  const job = await take<{ submissionId: string }>(db, ['rebuild'], LOCK_SECONDS);
  if (!job) return false;
  const id = job.payload.submissionId;
  try {
    const { rows } = await db.query<{ manifest: unknown; network: string; contract_id: string }>(
      `update vkscope.submissions set status = 'running', step = 'Starting' where id = $1 returning manifest, network, contract_id`,
      [id],
    );
    const s = rows[0];
    if (!s) return (await finish(db, job), true);
    const parsed = parseManifest(s.manifest);
    if (!parsed.ok) throw new Error(`invalid manifest: ${parsed.errors.join('; ')}`);
    let steps = Promise.resolve<unknown>(null);
    const result = await (options.build ?? rebuild)(parsed.manifest, {
      tools: options.tools,
      onStep: (name) =>
        (steps = steps.then(() => db.query('update vkscope.submissions set step = $2 where id = $1', [id, name]))),
    });
    await steps;
    result.steps = result.steps.map((x) => ({ ...x, log: x.log.slice(-MAX_LOG) }));
    await save(db, id, s, result);
    await finish(db, job);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const again = await fail(db, job, message);
    // The reason can name internal hosts or paths, so it stays in the private job table.
    await db.query(
      `update vkscope.submissions set status = $2, step = $3, finished_at = case when $2 = 'failed' then now() end where id = $1`,
      [
        id,
        again ? 'queued' : 'failed',
        again
          ? 'Our worker had a problem. Waiting to try again'
          : 'Our worker had a problem. This says nothing about the circuit',
      ],
    );
  }
  return true;
}

async function save(db: Db, id: string, s: { network: string; contract_id: string }, result: RebuildResult) {
  await transaction(db, async (q) => {
    const { rows } = await q.query<{ report: Report; under_review: boolean }>(
      `select case when c.under_review then v.report else c.report end as report, c.under_review from vkscope.contracts c
        left join vkscope_private.reviews v on v.network = c.network and v.contract_id = c.id and v.source = 'ledger'
        where c.network = $1 and c.id = $2`,
      [s.network, s.contract_id],
    );
    const contract = rows[0];
    const merged = contract ? applyRebuild(contract.report, result) : null;
    const withheld = s.network === 'mainnet' && merged !== null && (contract!.under_review || hasCritical(merged));
    if (withheld) {
      await q.query(
        `insert into vkscope_private.reviews (network, contract_id, source, report) values ($1, $2, 'rebuild', $3)
          on conflict (network, contract_id, source) do update set report = excluded.report, state = 'pending', cleared_at = null`,
        [s.network, s.contract_id, JSON.stringify(merged)],
      );
      await enqueue(q, 'notify-review', s, { dedupe: `review:rebuild:${id}` });
    }
    await q.query(
      `update vkscope.submissions set status = 'done', step = null, result = $2, withheld = $3, finished_at = now() where id = $1`,
      [id, JSON.stringify(result), withheld],
    );
  });
}
