import { enqueue, fail, finish, take, transaction, type Db, type Job } from '@vkscope/db';
import {
  changeEmail,
  ForbiddenTargetError,
  postWebhook,
  title,
  unsubscribeToken,
  type ChangeEvent,
  type SendEmail,
} from '@vkscope/notify';

export interface AlertOptions {
  site: string;
  secret: string;
  email: SendEmail;
  /** Where critical mainnet findings are announced. The message has no details. */
  reviewEmail: string | null;
  allowLocalWebhooks?: boolean;
}

const EVENT = `e.id, e.network, e.contract_id as contract, e.kind, e.before, e.after, e.from_ledger as "fromLedger", e.to_ledger as "toLedger"`;

/** Runs waiting alert jobs until none is ready. */
export async function runAlerts(db: Db, options: AlertOptions): Promise<number> {
  let done = 0;
  for (;;) {
    const job = await take<Record<string, unknown>>(
      db,
      ['fan-out', 'deliver', 'notify-review', 'notify-correction'],
      60,
    );
    if (!job) return done;
    try {
      if (job.kind === 'fan-out') await fanOut(db, job);
      else if (job.kind === 'deliver') await deliver(db, job, options);
      else if (job.kind === 'notify-review') await announceReview(job, options);
      else await announceCorrection(db, job, options);
      await finish(db, job);
      done++;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const again = await fail(db, job, message, !(e instanceof ForbiddenTargetError));
      if (!again && job.kind === 'deliver') {
        await db.query(`update vkscope.deliveries set status = 'failed', detail = $2 where id = $1`, [
          job.payload['deliveryId'],
          message,
        ]);
      }
    }
  }
}

/** One delivery for each watch and event. The unique index makes a repeated job harmless. */
const fanOut = (db: Db, job: Job<Record<string, unknown>>) =>
  transaction(db, async (q) => {
    const { rows } = await q.query<{ id: number }>(
      `insert into vkscope.deliveries (watch_id, event_id)
        select w.id, e.id from vkscope.events e join vkscope.watches w on w.network = e.network and w.contract_id = e.contract_id
          and w.created_at <= e.created_at where e.id = $1
        on conflict do nothing returning id`,
      [job.payload['eventId']],
    );
    for (const r of rows)
      await enqueue(q, 'deliver', { deliveryId: r.id }, { dedupe: `delivery:${r.id}`, maxAttempts: 8 });
  });

async function deliver(db: Db, job: Job<Record<string, unknown>>, o: AlertOptions) {
  const { rows } = await db.query<ChangeEvent & { status: string; watch: string; channel: string; url: string; secret: string; to: string; delivery: number }>(
    `select ${EVENT}, d.id as delivery, d.status, w.id as watch, w.channel, w.url, w.secret, u.email as to
      from vkscope.deliveries d join vkscope.events e on e.id = d.event_id join vkscope.watches w on w.id = d.watch_id
      join auth.users u on u.id = w.user_id where d.id = $1`,
    [job.payload['deliveryId']],
  ); // prettier-ignore
  const d = rows[0];
  // The watch was removed, or an earlier attempt succeeded and stopped before it was marked as done.
  if (!d || d.status === 'sent') return;
  if (d.channel === 'email') {
    const unsubscribeUrl = `${o.site}/unsubscribe?watch=${d.watch}&token=${unsubscribeToken(d.watch, o.secret)}`;
    await o.email({
      to: d.to,
      ...changeEmail(d, o.site, unsubscribeUrl),
      unsubscribeUrl,
      idempotencyKey: `delivery-${d.delivery}`,
    });
  } else {
    const payload = {
      id: `delivery-${d.delivery}`,
      type: `contract.${d.kind}`,
      title: title(d),
      network: d.network,
      contract: d.contract,
      before: d.before,
      after: d.after,
      fromLedger: d.fromLedger,
      toLedger: d.toLedger,
      url: `${o.site}/contract/${d.network}/${d.contract}`,
    };
    await postWebhook(d.url, d.secret, payload, { allowLocal: o.allowLocalWebhooks ?? false });
  }
  await db.query(`update vkscope.deliveries set status = 'sent', detail = null, sent_at = now() where id = $1`, [
    d.delivery,
  ]);
}

async function announceReview(job: Job<Record<string, unknown>>, o: AlertOptions) {
  if (!o.reviewEmail) throw new Error('REVIEW_EMAIL is not set');
  await o.email({
    to: o.reviewEmail,
    subject: 'A contract needs private review',
    text: 'A check found a possible serious problem on mainnet. The public page says "under review".\n\nRun this on the server to read it:\n\nnode apps/indexer/dist/main.js reviews\n\nDo not publish it. Follow SECURITY.md.',
    idempotencyKey: `review-${job.id}`,
  });
}

async function announceCorrection(db: Db, job: Job<Record<string, unknown>>, o: AlertOptions) {
  if (!o.reviewEmail) throw new Error('REVIEW_EMAIL is not set');
  const { rows } = await db.query<{ network: string; contract_id: string; message: string; contact: string }>(
    'select network, contract_id, message, contact from vkscope_private.corrections where id = $1',
    [job.payload['id']],
  );
  const c = rows[0];
  if (!c) return;
  await o.email({
    to: o.reviewEmail,
    subject: `Correction for ${c.contract_id.slice(0, 8)}… on ${c.network}`,
    text: `Contract: ${c.contract_id} (${c.network})\nContact: ${c.contact}\n\n${c.message}\n\nWritten by a visitor. Check it before you act on it.`,
    idempotencyKey: `correction-${job.id}`,
  });
}
