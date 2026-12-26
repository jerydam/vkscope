import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Email {
  to: string;
  subject: string;
  text: string;
  /** Sending twice with the same key sends one message. */
  idempotencyKey: string;
  unsubscribeUrl?: string;
}
export type SendEmail = (email: Email) => Promise<void>;

/** Sends through Resend's HTTP API. */
export const resendSender =
  (apiKey: string, from: string, request: typeof fetch = fetch): SendEmail =>
  async (m) => {
    const r = await request('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        'idempotency-key': m.idempotencyKey,
      },
      body: JSON.stringify({
        from,
        to: [m.to],
        subject: m.subject,
        text: m.text,
        ...(m.unsubscribeUrl
          ? {
              headers: {
                'List-Unsubscribe': `<${m.unsubscribeUrl}>`,
                'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
              },
            }
          : {}),
      }),
    });
    if (!r.ok) throw new Error(`Resend answered ${r.status}`);
  };

/** Writes each message to a folder. For local development and tests. */
export const fileSender =
  (dir: string): SendEmail =>
  async (m) => {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${Date.now()}-${randomUUID()}.json`);
    writeFileSync(`${file}.part`, JSON.stringify(m, null, 2));
    renameSync(`${file}.part`, file);
  };

/** Uses Resend when it is configured, and a local folder otherwise. In production a missing key is an error. */
export function senderFromEnv(env: NodeJS.ProcessEnv): SendEmail {
  if (env['RESEND_API_KEY']) {
    if (!env['EMAIL_FROM']) throw new Error('EMAIL_FROM is not set');
    return resendSender(env['RESEND_API_KEY'], env['EMAIL_FROM']);
  }
  if (env['LOCAL_MAIL_DIR']) return fileSender(env['LOCAL_MAIL_DIR']);
  return () => Promise.reject(new Error('email is not configured: set RESEND_API_KEY and EMAIL_FROM'));
}
