import type { Db, Queryable } from './connect.js';

export interface Job<T = unknown> {
  id: number;
  kind: string;
  payload: T;
  attempts: number;
  maxAttempts: number;
}

/** Adds a job. A job with the same dedupe key is added once. */
export async function enqueue(
  q: Queryable,
  kind: string,
  payload: unknown,
  options: { dedupe?: string; maxAttempts?: number } = {},
): Promise<boolean> {
  const r = await q.query(
    `insert into vkscope_private.jobs (kind, payload, dedupe, max_attempts) values ($1, $2, $3, $4) on conflict (dedupe) do nothing`,
    [kind, JSON.stringify(payload), options.dedupe ?? null, options.maxAttempts ?? 5],
  );
  return r.rowCount === 1;
}

/**
 * Takes the next job. A worker that dies keeps its lock only until `lockSeconds` pass, then another takes over.
 * A job that has used all its attempts this way is marked as failed.
 */
export async function take<T>(db: Db, kinds: string[], lockSeconds: number): Promise<Job<T> | null> {
  await db.query(
    `update vkscope_private.jobs set status = 'failed', last_error = 'the worker stopped before the job ended'
      where status = 'running' and locked_until < now() and attempts >= max_attempts and kind = any($1)`,
    [kinds],
  );
  const r = await db.query<Job<T>>(
    `update vkscope_private.jobs j set status = 'running', attempts = attempts + 1, locked_until = now() + make_interval(secs => $2)
      where j.id = (
        select id from vkscope_private.jobs
         where kind = any($1) and ((status = 'queued' and run_at <= now()) or (status = 'running' and locked_until < now()))
         order by run_at, id limit 1 for update skip locked)
      returning j.id, j.kind, j.payload, j.attempts, j.max_attempts as "maxAttempts"`,
    [kinds, lockSeconds],
  );
  return r.rows[0] ?? null;
}

export const finish = async (q: Queryable, job: Job): Promise<void> => {
  await q.query(
    `update vkscope_private.jobs set status = 'done', locked_until = null, last_error = null where id = $1`,
    [job.id],
  );
};

/** Waits longer after each failure, with some randomness so retries do not arrive together. */
export const backoffSeconds = (attempt: number, random = Math.random()): number =>
  Math.round(Math.min(6 * 3600, 30 * 4 ** (attempt - 1)) * (0.75 + random / 2));

/** Records a failure. Returns true when the job will be tried again. */
export async function fail(q: Queryable, job: Job, error: string, retry = true): Promise<boolean> {
  const again = retry && job.attempts < job.maxAttempts;
  await q.query(
    `update vkscope_private.jobs set status = $2, last_error = $3, locked_until = null, run_at = now() + make_interval(secs => $4) where id = $1`,
    [job.id, again ? 'queued' : 'failed', error.slice(0, 500), backoffSeconds(job.attempts)],
  );
  return again;
}
