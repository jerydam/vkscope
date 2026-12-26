import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';

const TIMEOUT_MS = 10_000;

/** A webhook target that must not be used. Trying again would not help. */
export class ForbiddenTargetError extends Error {
  override name = 'ForbiddenTargetError';
}

export interface WebhookOptions {
  /** Permits http and local addresses. For local development and tests only. */
  allowLocal?: boolean;
  resolve?: (host: string) => Promise<string[]>;
}

/** Only ordinary public addresses. Everything reserved, private, local, tunnelled or translated is refused. */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  // `process` turns an IPv4-mapped IPv6 address into the IPv4 address it stands for.
  return ipaddr.process(address).range() === 'unicast';
}

export function checkWebhookUrl(text: string, options: WebhookOptions = {}): URL {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ForbiddenTargetError('Enter a full URL, such as https://example.org/hook');
  }
  if (text.length > 2000) throw new ForbiddenTargetError('The URL is too long');
  if (options.allowLocal && url.protocol === 'http:') return url;
  if (url.protocol !== 'https:') throw new ForbiddenTargetError('The URL must start with https://');
  if (url.username || url.password) throw new ForbiddenTargetError('The URL must not contain a user name or password');
  if (options.allowLocal) return url;
  if (url.port !== '' && url.port !== '8443') throw new ForbiddenTargetError('Only ports 443 and 8443 are allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (
    isIP(host)
      ? !isPublicAddress(host)
      : !host.includes('.') || /\.(local|localhost|internal|home\.arpa)\.?$/i.test(host)
  ) {
    throw new ForbiddenTargetError('The URL must point to a public server');
  }
  return url;
}

export const newSecret = (): string => `whsec_${randomBytes(32).toString('base64url')}`;

/** `t` is part of what is signed, so a receiver can refuse old messages. */
export const sign = (secret: string, seconds: number, body: string): string =>
  `t=${seconds},v1=${createHmac('sha256', secret).update(`${seconds}.${body}`).digest('hex')}`;

export function verifySignature(secret: string, header: string, body: string, now: number, toleranceSeconds = 300) {
  const seconds = Number(/^t=(\d{1,12}),v1=[0-9a-f]{64}$/.exec(header)?.[1]);
  if (!Number.isInteger(seconds) || Math.abs(now - seconds) > toleranceSeconds) return false;
  return timingSafeEqual(Buffer.from(sign(secret, seconds, body)), Buffer.from(header));
}

const resolveAll = async (host: string) => (await dnsLookup(host, { all: true })).map((a) => a.address);

/**
 * Sends one signed POST. The name is resolved once, every address is checked, and the connection goes to the
 * checked address, so a name that changes in between cannot reach a private server. Redirects are not followed.
 */
export async function postWebhook(
  target: string,
  secret: string,
  payload: { id: string },
  options: WebhookOptions = {},
): Promise<number> {
  const url = checkWebhookUrl(target, options);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : await (options.resolve ?? resolveAll)(host);
  if (addresses.length === 0) throw new Error('the name has no address');
  if (!options.allowLocal && !addresses.every(isPublicAddress)) {
    throw new ForbiddenTargetError('The URL must point to a public server');
  }
  const address = addresses[0]!;
  const family = isIP(address);
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'POST',
        agent: false,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        lookup: (_host, o, done) => {
          if (o.all) done(null, [{ address, family }]);
          else done(null, address, family);
        },
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'user-agent': 'vkscope-webhook/1',
          'x-vkscope-delivery': payload.id,
          'x-vkscope-signature': sign(secret, Math.floor(Date.now() / 1000), body),
        },
      },
      (res) => {
        // The answer's body is never read, so it cannot be large or leak into our logs.
        res.destroy();
        const status = res.statusCode ?? 0;
        if (status >= 200 && status < 300) resolve(status);
        else reject(new Error(`the server answered ${status}`));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}
