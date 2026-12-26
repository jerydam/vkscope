import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as n from '../src/index.js';

async function server(status = 200, headers: Record<string, string> = {}) {
  const seen: { headers: Record<string, unknown>; body: string }[] = [];
  const s = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seen.push({ headers: req.headers, body });
      res.writeHead(status, headers).end('x'.repeat(1000));
    });
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return { seen, port: (s.address() as AddressInfo).port, stop: () => s.close() };
}

describe('webhook targets', () => {
  it.each([
    'http://example.org/', 'ftp://example.org', 'file:///etc/passwd', 'not a url', 'https://user:pw@example.org/',
    'https://example.org:22/', 'https://localhost/', 'https://db.internal/', 'https://printer.local/', 'https://intranet/',
    'https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.1/', 'https://10.0.0.1/', 'https://172.16.0.1/',
    'https://192.168.1.1/', 'https://169.254.169.254/latest/meta-data', 'https://100.64.0.1/', 'https://0.0.0.0/',
    'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[fd00::1]/', 'https://[fe80::1]/', 'https://[64:ff9b::7f00:1]/',
    'https://[2002:7f00:1::]/', 'https://224.0.0.1/',
  ])('refuses %s', (url) => expect(() => n.checkWebhookUrl(url)).toThrow(n.ForbiddenTargetError)); // prettier-ignore
  it('accepts public servers', () => {
    for (const u of [
      'https://example.org/a?b=c',
      'https://example.org:8443/',
      'https://1.1.1.1/',
      'https://[2606:4700:4700::1111]/',
    ])
      expect(n.checkWebhookUrl(u).href).toBeTruthy();
  });
  it('refuses a public name when any of its addresses is private', async () => {
    const resolve = async () => ['93.184.216.34', '10.0.0.5'];
    await expect(n.postWebhook('https://rebind.example.org/', 's', { id: '1' }, { resolve })).rejects.toThrow(
      n.ForbiddenTargetError,
    );
  });
  it('connects to the address it checked and resolves once', async () => {
    const s = await server();
    const resolve = vi.fn(async () => ['127.0.0.1']);
    await n.postWebhook(
      `http://does-not-exist.example:${s.port}/hook`,
      'key',
      { id: 'd1' },
      { resolve, allowLocal: true },
    );
    expect(resolve).toHaveBeenCalledTimes(1);
    const [got] = s.seen;
    const now = Math.floor(Date.now() / 1000);
    const header = String(got!.headers['x-vkscope-signature']);
    expect(n.verifySignature('key', header, got!.body, now)).toBe(true);
    expect(n.verifySignature('other', header, got!.body, now)).toBe(false);
    expect(n.verifySignature('key', header, got!.body + ' ', now)).toBe(false);
    expect(n.verifySignature('key', header, got!.body, now + 600)).toBe(false);
    s.stop();
  });
  it('does not follow redirects', async () => {
    const inner = await server();
    const s = await server(302, { location: `http://127.0.0.1:${inner.port}/` });
    await expect(n.postWebhook(`http://127.0.0.1:${s.port}/`, 'k', { id: '1' }, { allowLocal: true })).rejects.toThrow(
      '302',
    );
    expect(inner.seen).toHaveLength(0);
    s.stop();
    inner.stop();
  });
});

describe('email', () => {
  const mail = {
    to: 'a@example.org',
    subject: 's',
    text: 't',
    idempotencyKey: 'k',
    unsubscribeUrl: 'https://x.example/u',
  };
  it('calls Resend with an idempotency key', async () => {
    const request = vi.fn<typeof fetch>(async () => new Response('{}'));
    await n.resendSender('key', 'v <v@example.org>', request)(mail);
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails');
    expect(init!.headers).toMatchObject({ authorization: 'Bearer key', 'idempotency-key': 'k' });
    expect(JSON.parse(String(init!.body))).toMatchObject({
      to: ['a@example.org'],
      headers: { 'List-Unsubscribe': '<https://x.example/u>' },
    });
    await expect(n.resendSender('key', 'v', async () => new Response('', { status: 500 }))(mail)).rejects.toThrow(
      '500',
    );
  });
  it('writes to a folder for local use, and refuses to run unconfigured', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mail-'));
    await n.senderFromEnv({ LOCAL_MAIL_DIR: dir })(mail);
    expect(JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]!), 'utf8'))).toMatchObject({ subject: 's' });
    await expect(n.senderFromEnv({})(mail)).rejects.toThrow('not configured');
  });
  it('does not reveal withheld values', () => {
    const e = {
      id: 1,
      network: 'mainnet',
      contract: 'C'.repeat(56),
      kind: 'key',
      before: { withheld: true },
      after: ['ab'],
      fromLedger: 1,
      toLedger: 2,
    };
    expect(n.changeEmail(e, 'https://x.example', 'u').text).toContain('Before: withheld while under review');
  });
  it('signs unsubscribe links', () => {
    const t = n.unsubscribeToken('w', 's');
    expect([
      n.checkUnsubscribe('w', t, 's'),
      n.checkUnsubscribe('x', t, 's'),
      n.checkUnsubscribe('w', '', 's'),
    ]).toEqual([true, false, false]);
  });
});
