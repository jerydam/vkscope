import 'server-only';
import { allow } from '@vkscope/db';
import { clientAddress, db, secret } from './server';

export const API_LIMIT = 60;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Runs a read-only request with a rate limit, open CORS and one error format. */
export async function api(request: Request, run: () => Promise<unknown>): Promise<Response> {
  const headers: Record<string, string> = { 'access-control-allow-origin': '*' };
  try {
    const l = await allow(db(), 'api', clientAddress(request.headers), API_LIMIT, 60, secret());
    Object.assign(headers, {
      'ratelimit-limit': String(l.limit),
      'ratelimit-remaining': String(l.remaining),
      'ratelimit-reset': String(l.reset),
    });
    if (!l.ok) throw Object.assign(new ApiError(429, 'Too many requests. Wait and try again.'), {});
    return Response.json(await run(), { headers: { ...headers, 'cache-control': 'public, max-age=60' } });
  } catch (e) {
    if (!(e instanceof ApiError)) console.error(e);
    const [status, message] =
      e instanceof ApiError ? [e.status, e.message] : [500, 'Something went wrong on our side.'];
    if (status === 429) headers['retry-after'] = headers['ratelimit-reset']!;
    return Response.json(
      { error: { status, message } },
      { status, headers: { ...headers, 'cache-control': 'no-store' } },
    );
  }
}

export const NETWORK = /^(mainnet|testnet)$/;
export const CONTRACT = /^C[A-Z2-7]{55}$/;
export const HASH = /^[0-9a-f]{64}$/;
