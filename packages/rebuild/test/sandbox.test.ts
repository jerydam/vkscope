import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkSandbox, download, plain, runSandboxed, toolsDir, type SandboxRun } from '../src/index.js';

const tools = toolsDir();
const work = mkdtempSync(join(tmpdir(), 'sandbox-test-'));
afterAll(() => rmSync(work, { recursive: true }));
const sh = (script: string, extra: Partial<SandboxRun> = {}) =>
  runSandboxed({ command: ['sh', '-c', script], tools, limits: { seconds: 15 }, ...extra });

beforeAll(async () => expect(await checkSandbox(tools)).toBeNull());

describe('the sandbox blocks', () => {
  it('network access, even to this machine', async () => {
    let hits = 0;
    const server = createServer((_q, r) => (hits++, r.end('x'))).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const { port } = server.address() as AddressInfo;
    const js = `fetch('http://127.0.0.1:${port}').then(()=>console.log('REACHED'),()=>console.log('blocked'));fetch('https://1.1.1.1').then(()=>console.log('REACHED'),()=>console.log('blocked'))`;
    const r = await runSandboxed({ command: ['node', '-e', js], tools, limits: { seconds: 15 } });
    server.close();
    expect(r.log.trim().split('\n')).toEqual(['blocked', 'blocked']);
    expect(hits).toBe(0);
  });

  it('secrets in the environment and in files', async () => {
    process.env['SECRET_TOKEN'] = 'hunter2';
    writeFileSync(join(work, 'secret'), 'hunter2');
    const r = await sh(`env; cat ${work}/secret /etc/passwd ~/.ssh/* /proc/1/environ; ls /home /root /etc /var /run`);
    delete process.env['SECRET_TOKEN'];
    expect(r.log).not.toContain('hunter2');
    expect(r.log).not.toContain('root:');
    const env = (await sh('env')).log.trim().split('\n').map((l) => l.split('=')[0]).sort(); // prettier-ignore
    expect(env.filter((k) => !['PWD', 'SHLVL', '_', 'OLDPWD'].includes(k!))).toEqual(['HOME', 'LANG', 'PATH']);
  });

  it('other processes', async () => {
    const r = await sh('ls -d /proc/[0-9]* | wc -l');
    expect(Number(r.log)).toBeLessThan(8);
  });

  it('writes to the system, the tools and the inputs', async () => {
    writeFileSync(join(work, 'input'), 'original');
    const r = await sh('for f in /usr/x /tools/x /x /in/file; do echo bad > $f && echo WROTE; done; cat /in/file', {
      read: { [join(work, 'input')]: '/in/file' },
    });
    expect(r.log).not.toContain('WROTE');
    expect(r.log).toContain('original');
  });

  it('fork bombs', async () => {
    const start = Date.now();
    const r = await sh('f() { f | f & }; f; sleep 1; for i in $(seq 200); do sleep 5 & done; wait', {
      limits: { seconds: 6, processes: 40 },
    });
    expect(r.log).toMatch(/fork|Resource temporarily unavailable/i);
    expect(Date.now() - start).toBeLessThan(12_000);
  });

  it('files over the limit, and filling the disk', async () => {
    const out = mkdtempSync(join(work, 'out-'));
    await sh('head -c 50M /dev/zero > /out/big', { out, limits: { seconds: 15, fileMb: 5 } });
    expect(statSync(join(out, 'big')).size).toBeLessThanOrEqual(5 * 1024 * 1024);
    const r = await sh('for i in 1 2 3 4; do head -c 9M /dev/zero > /work/$i || echo full; done', {
      limits: { seconds: 15, diskMb: 20, fileMb: 10 },
    });
    expect(r.log).toContain('full');
  });

  it('memory over the limit', async () => {
    const js = 'const a=[];for(;;){a.push(Buffer.alloc(16<<20,1));console.log(a.length*16)}';
    const r = await runSandboxed({ command: ['node', '-e', js], tools, limits: { seconds: 20, memoryMb: 1024 } });
    expect(r.timedOut).toBe(false);
    expect(r.code).not.toBe(0);
    const reached = Math.max(...r.log.split('\n').filter((l) => /^\d+$/.test(l)).map(Number)); // prettier-ignore
    expect(reached).toBeGreaterThan(100);
    expect(reached).toBeLessThanOrEqual(1024);
  });

  it('jobs that never end, with all their children', async () => {
    const r = await sh('sleep 987 & sleep 987', { limits: { seconds: 1 } });
    expect(r.timedOut).toBe(true);
    await new Promise((x) => setTimeout(x, 300));
    const running = readdirSync('/proc').filter((p) => {
      if (!/^\d+$/.test(p)) return false;
      try {
        return readFileSync(`/proc/${p}/cmdline`, 'utf8').startsWith('sleep\x00987');
      } catch {
        return false;
      }
    });
    expect(running).toEqual([]);
  });

  it('floods of output and forged log lines', async () => {
    const r = await sh('yes | head -c 5M; echo end');
    expect(r.log.length).toBeLessThan(300_000);
    expect(plain('a\x1b[2K\x1b[1Ab\x07\r\nc')).toBe('ab\nc');
  });
});

describe('download', () => {
  const reply = (...rs: Response[]) => (async () => rs.shift()!) as unknown as typeof fetch;
  const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });
  let n = 0;
  const file = () => join(work, `dl-${n++}`);
  it('stays on the host list, also after a redirect', async () => {
    const github = 'https://github.com/a';
    for (const url of [
      'https://example.com/a',
      'http://github.com/a',
      'https://github.com:8443/a',
      'https://u:p@github.com/a',
      'https://169.254.169.254/latest',
    ])
      // prettier-ignore
      await expect(download(url, file(), 100, { fetch: reply(new Response('x')) })).rejects.toThrow('not allowed');
    for (const to of ['http://169.254.169.254/', 'https://evil.example/', 'file:///etc/passwd'])
      await expect(download(github, file(), 100, { fetch: reply(redirect(to)) })).rejects.toThrow('not allowed');
    const ok = reply(redirect('https://objects.githubusercontent.com/b'), new Response('hello'));
    expect(await download(github, file(), 100, { fetch: ok })).toMatch(/^2cf24dba/);
  });
  it('stops at the size limit and on endless redirects', async () => {
    await expect(download('https://github.com/a', file(), 3, { fetch: reply(new Response('hello')) })).rejects.toThrow('larger'); // prettier-ignore
    const loop = (async () => redirect('https://github.com/a')) as unknown as typeof fetch;
    await expect(download('https://github.com/a', file(), 3, { fetch: loop })).rejects.toThrow('too many');
  });
  it('retries a connection that stalls, and gives up after the last attempt', async () => {
    const hang = () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('he')) }));
    const target = file();
    const o = { stallSeconds: 0.2 };
    expect(await download('https://github.com/a', target, 100, { ...o, fetch: reply(hang(), new Response('hello')) })).toMatch(/^2cf24dba/); // prettier-ignore
    await expect(download('https://github.com/a', file(), 100, { ...o, attempts: 2, fetch: reply(hang(), hang()) })).rejects.toThrow('kept failing'); // prettier-ignore
    await expect(download('https://github.com/a', target, 100, { fetch: reply(new Response('hello')) })).rejects.toThrow('EEXIST'); // prettier-ignore
  });
});
