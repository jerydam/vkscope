import 'server-only';
import { connect, type Db } from '@vkscope/db';

const env = process.env;
const store = globalThis as { vkscopeDb?: Db };
/** One pool per process, kept across reloads in development. */
export const db = (): Db => {
  if (!env['DATABASE_URL']) throw new Error('DATABASE_URL is not set');
  return (store.vkscopeDb ??= connect(env['DATABASE_URL'], 5));
};
export const siteUrl = (): string => (env['SITE_URL'] ?? 'http://localhost:3000').replace(/\/$/, '');
export const secret = (): string => {
  const s = env['APP_SECRET'];
  if (!s || s.length < 32) throw new Error('APP_SECRET must have at least 32 characters');
  return s;
};
/** Local shortcuts must never work on a public site, whatever the environment says. */
export const isLocal = (): boolean => ['localhost', '127.0.0.1'].includes(new URL(siteUrl()).hostname);
/** Sign-in, watch lists and alerts need Supabase Auth. Without it the site hides them, and the rest works. */
export const accounts = (): boolean =>
  isLocal() ? env['ACCOUNTS'] !== 'off' : Boolean(env['SUPABASE_URL'] && env['SUPABASE_PUBLISHABLE_KEY']);
export const repoUrl = (): string | null => env['REPOSITORY_URL'] ?? null;

/** The platform's proxy sets this header. Only the last entry is trusted, because a client can add earlier ones. */
export const clientAddress = (h: Headers): string => h.get('x-forwarded-for')?.split(',').at(-1)?.trim() || 'unknown';
