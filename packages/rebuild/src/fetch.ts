import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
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

/** Downloads to `file` and returns its SHA-256. Every redirect must stay on the host list. */
export async function download(
  url: string,
  file: string,
  maxBytes: number,
  options: { fetch?: typeof fetch; seconds?: number } = {},
): Promise<string> {
  const { fetch: get = fetch, seconds = 900 } = options;
  const signal = AbortSignal.timeout(seconds * 1000);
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
        size += chunk.length;
        if (size > maxBytes) return done(new DownloadError(`file is larger than ${Math.round(maxBytes / 1048576)} MB`));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(r.body), meter, createWriteStream(file, { flags: 'wx' }));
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
