import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { connect, saveObservation, transaction } from '@vkscope/db';
import { fileSender, verifySignature } from '@vkscope/notify';
import type { Report } from '@vkscope/core';
import { runAlerts } from '../../indexer/dist/alerts.js';
import { DATABASE_URL, LOOT, mailDir, mailTo, signIn } from './helpers';

test('sign in, watch, get alerts, unsubscribe and delete the account', async ({ page, context }) => {
  const email = `watcher-${Date.now()}@example.org`;
  const db = connect(DATABASE_URL, 2);
  const got: { body: string; header: string }[] = [];
  const hook = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on(
      'end',
      () => (got.push({ body, header: String(req.headers['x-vkscope-signature']) }), res.writeHead(204).end()),
    );
  });
  await new Promise<void>((r) => hook.listen(0, '127.0.0.1', r));

  await page.goto('/watches');
  await expect(page).toHaveURL('/sign-in');
  await signIn(page, email);

  const { rows } = await db.query<{ id: string; report: Report; checked_ledger: number }>(
    `select id, report, checked_ledger from vkscope.contracts where network = 'mainnet' and kind = 'groth16-verifier' and archival = 'live' and id <> $1 order by id limit 1`,
    [LOOT],
  );
  const c = rows[0]!;
  await page.goto(`/watches?network=mainnet&contract=${c.id}`);
  await page.getByRole('button', { name: 'Watch', exact: true }).click();
  await expect(page.getByText('Added.')).toBeVisible();
  await page.getByRole('button', { name: 'Watch', exact: true }).click();
  await expect(page.getByText('You already watch this contract that way.')).toBeVisible();
  await page.getByLabel('Webhook', { exact: true }).check();
  await page.getByLabel('Webhook URL').fill('ftp://example.org/');
  await page.getByRole('button', { name: 'Watch', exact: true }).click();
  await expect(page.getByText('must start with https://')).toBeVisible();
  await page.getByLabel('Webhook URL').fill(`http://127.0.0.1:${(hook.address() as AddressInfo).port}/`);
  await page.getByRole('button', { name: 'Watch', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(2);
  await page.getByText('Signing secret').click();
  const secret = await page.locator('tbody code').innerText();

  const report = { ...c.report, ledger: c.checked_ledger + 10, wasmHash: 'ab'.repeat(32) };
  await transaction(db, (q) => saveObservation(q, { report, archival: 'live', lastModified: c.checked_ledger + 5, storedLinks: [], source: 'census' })); // prettier-ignore
  const { rows: s } = await db.query<{ id: string }>('select id from vkscope.watches where contract_id = $1', [c.id]);
  expect(s.length).toBe(2);
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(`${mailDir}/../secret`, 'utf8');
  await runAlerts(db, { site: 'http://localhost:3950', secret: app, email: fileSender(mailDir), reviewEmail: 'r@example.org', allowLocalWebhooks: true }); // prettier-ignore

  expect(got).toHaveLength(1);
  expect(verifySignature(secret, got[0]!.header, got[0]!.body, Date.now() / 1000)).toBe(true);
  const alert = mailTo(email).at(-1)!;
  expect(alert.subject).toContain('The code changed');
  await page.goto(`/contract/mainnet/${c.id}`);
  await expect(page.getByText('We saw 1 change (code)')).toBeVisible();

  await page.goto(/http:\S+unsubscribe\S+/.exec(alert.text)![0]);
  await page.getByRole('button', { name: 'Stop emails' }).click();
  await expect(page.getByText('You will get no more emails')).toBeVisible();
  await page.goto('/watches');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: /^Remove/ }).click();
  await expect(page.locator('tbody tr')).toHaveCount(0);

  const cookies = await context.cookies();
  await page.getByText('Delete my account').first().click();
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await expect(page.getByText('were deleted')).toBeVisible();
  // The old cookie is still correctly signed, but the account is gone.
  await context.addCookies(cookies);
  await page.goto('/watches');
  await expect(page).toHaveURL('/sign-in');
  hook.close();
  await db.end();
});

test('a forged session or sign-in link is refused', async ({ page, context }) => {
  await context.addCookies([
    { name: 'vkscope_session', value: 'WyJ4Iiw5OTk5OTk5OTk5XQ.AAAA', domain: 'localhost', path: '/' },
  ]);
  await page.goto('/watches');
  await expect(page).toHaveURL('/sign-in');
  await page.goto('/auth/confirm?token_hash=abc.def');
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('This link has expired')).toBeVisible();
});

test('a correction is stored privately', async ({ page }) => {
  await page.goto(`/corrections?network=mainnet&contract=${LOOT}`);
  await page.getByLabel('What is wrong').fill('The number of public inputs should be five.');
  await page.getByLabel('How can we reach you?').fill('dev@example.org');
  await page.getByRole('button', { name: 'Send report' }).click();
  await expect(page.getByText('Thank you.')).toBeVisible();
});
