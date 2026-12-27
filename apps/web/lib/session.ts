import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { cache } from 'react';
import { senderFromEnv } from '@vkscope/notify';
import { accounts, db, isLocal, secret, siteUrl } from './server';

const COOKIE = 'vkscope_session';
const DAYS = 14;

/** `purpose` is signed too, so a sign-in link can never be used as a session, or the other way round. */
function seal(purpose: string, value: string, seconds: number): string {
  const body = Buffer.from(JSON.stringify([value, Math.floor(Date.now() / 1000) + seconds])).toString('base64url');
  return `${body}.${createHmac('sha256', secret()).update(`${purpose}.${body}`).digest('base64url')}`;
}
function open(purpose: string, token: string): string | null {
  const [body = '', mac = ''] = token.split('.');
  const want = createHmac('sha256', secret()).update(`${purpose}.${body}`).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const [value, expires] = JSON.parse(Buffer.from(body, 'base64url').toString()) as [string, number];
  return expires > Date.now() / 1000 ? value : null;
}

const supabase = () => {
  const [url, key] = [process.env['SUPABASE_URL'], process.env['SUPABASE_PUBLISHABLE_KEY']];
  return url && key ? { url, headers: { apikey: key, 'content-type': 'application/json' } } : null;
};

/** Emails a sign-in link. Supabase Auth sends it in production. Locally we write it to the mail folder. */
export async function sendSignInLink(email: string): Promise<void> {
  if (!accounts()) throw new Error('sign-in is not configured');
  const s = supabase();
  if (s) {
    const r = await fetch(`${s.url}/auth/v1/otp`, {
      method: 'POST',
      headers: s.headers,
      body: JSON.stringify({ email, create_user: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`Supabase Auth answered ${r.status}`);
    return;
  }
  const token = seal('sign-in', email, 900);
  await senderFromEnv(process.env)({
    to: email,
    subject: 'Sign in',
    text: `Open this link to sign in: ${siteUrl()}/auth/confirm?token_hash=${token}`,
    idempotencyKey: token,
  });
}

/** Exchanges the token of a sign-in link for a session. */
export async function confirmSignIn(token: string): Promise<boolean> {
  if (!accounts()) return false;
  const s = supabase();
  let userId: string | null = null;
  if (s) {
    const r = await fetch(`${s.url}/auth/v1/verify`, {
      method: 'POST',
      headers: s.headers,
      body: JSON.stringify({ type: 'email', token_hash: token }),
      signal: AbortSignal.timeout(10_000),
    });
    if (r.ok) userId = ((await r.json()) as { user?: { id?: string } }).user?.id ?? null;
  } else if (isLocal()) {
    const email = open('sign-in', token);
    if (email) {
      const { rows } = await db().query<{ id: string }>(
        'insert into auth.users (email) values ($1) on conflict (email) do update set email = excluded.email returning id',
        [email],
      );
      userId = rows[0]!.id;
    }
  }
  if (!userId) return false;
  (await cookies()).set(COOKIE, seal('session', userId, DAYS * 86_400), {
    httpOnly: true,
    sameSite: 'lax',
    secure: !isLocal(),
    path: '/',
    maxAge: DAYS * 86_400,
  });
  return true;
}

export const signOut = async (): Promise<void> => void (await cookies()).delete(COOKIE);

/** The signed-in user. Checked against the database, so a deleted account loses access at once. */
export const currentUser = cache(async (): Promise<{ id: string; email: string } | null> => {
  if (!accounts()) return null;
  const token = (await cookies()).get(COOKIE)?.value;
  const id = token ? open('session', token) : null;
  if (!id) return null;
  return (
    (await db().query<{ id: string; email: string }>('select id, email from auth.users where id = $1', [id])).rows[0] ??
    null
  );
});
