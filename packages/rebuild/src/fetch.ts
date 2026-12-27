import { createHash } from 'node:crypto';
import { createWriteStream, rmSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** Hosts a job may download from. This is the only step with a network. */
export const HOSTS = new Set([
  'codeload.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'raw.githubusercontent.com',
  'media.githubusercontent.com',
  'circom.info',
  'storage.googleapis.com',
  'hermez.s3-eu-west-1.amazonaws.com',
  'pse-trusted-setup-ppot.s3.eu-central-1.amazonaws.com',
]);

export class DownloadError extends Error {
  override name = 'DownloadError';
}

interface DownloadOptions {
  fetch?: typeof fetch;
  /** Limit for one attempt. */
  seconds?: number;
  /** An attempt that receives nothing for this long is stopped. */
  stallSeconds?: number;
  attempts?: number;
}

/**
 * Downloads to `file` and returns its SHA-256. Every redirect must stay on the host list. A network failure is
 * tried again. A refusal, such as a missing or oversized file, is not.
 */
export async function download(
  url: string,
  file: string,
  maxBytes: number,
  options: DownloadOptions = {},
): Promise<string> {
  const { attempts = 3 } = options;
  for (let attempt = 1; ; attempt++) {
    try {
      return await downloadOnce(url, file, maxBytes, options);
    } catch (e) {
      // A file that was there before is not ours to replace.
      if (e instanceof DownloadError || (e as NodeJS.ErrnoException).code === 'EEXIST') throw e;
      if (attempt >= attempts) throw new DownloadError(`the download from ${new URL(url).host} kept failing`);
      rmSync(file, { force: true });
    }
  }
}

async function downloadOnce(url: string, file: string, maxBytes: number, options: DownloadOptions): Promise<string> {
  const { fetch: get = fetch, seconds = 900, stallSeconds = 30 } = options;
  const stalled = new AbortController();
  const timer = setTimeout(() => stalled.abort(new Error('the download stalled')), stallSeconds * 1000);
  try {
    return await transfer(
      url,
      file,
      maxBytes,
      get,
      AbortSignal.any([stalled.signal, AbortSignal.timeout(seconds * 1000)]),
      () => timer.refresh(),
    );
  } finally {
    clearTimeout(timer);
  }
}

async function transfer(
  url: string,
  file: string,
  maxBytes: number,
  get: typeof fetch,
  signal: AbortSignal,
  onData: () => void,
): Promise<string> {
  let next = new URL(url);
  for (let hop = 0; hop < 5; hop++) {
    if (next.protocol !== 'https:' || next.port || next.username || next.password || !HOSTS.has(next.hostname)) {
      throw new DownloadError(`downloads from ${next.host} are not allowed`);
    }
    const r = await get(next, { redirect: 'manual', signal, credentials: 'omit' });
    if (r.status >= 300 && r.status < 400) {
      await r.body?.cancel();
      next = new URL(r.headers.get('location') ?? '', next);
      continue;
    }
    if (!r.ok || !r.body) throw new DownloadError(`${next.host} returned ${r.status}`);
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        onData();
        size += chunk.length;
        if (size > maxBytes) return done(new DownloadError(`file is larger than ${Math.round(maxBytes / 1048576)} MB`));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(r.body), meter, createWriteStream(file, { flags: 'wx' }), { signal });
    return hash.digest('hex');
  }
  throw new DownloadError('too many redirects');
}

export async function downloadChecked(
  ref: { url: string; sha256: string },
  file: string,
  maxBytes: number,
): Promise<void> {
  const got = await download(ref.url, file, maxBytes);
  if (got !== ref.sha256) throw new DownloadError(`the file has SHA-256 ${got}, but the manifest says ${ref.sha256}`);
}
