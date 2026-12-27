import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { LOOT } from './helpers';

test('form errors name the field and keep what was typed', async ({ page }) => {
  await page.goto(`/submit?network=mainnet&contract=${LOOT}`);
  await page.getByLabel('GitHub repository').fill('https://github.com/a/b');
  await page.getByLabel('Commit').fill('main');
  await page.getByLabel('Main .circom file').fill('../x.circom');
  await page.getByRole('button', { name: 'Submit circuit' }).click();
  await expect(page.getByText('commit: has the wrong form')).toBeVisible();
  await expect(page.getByText('circuit: has the wrong form')).toBeVisible();
  await expect(page.getByLabel('Commit')).toHaveValue('main');
});

// Downloads a public repository and setup file, and needs the sandbox and `scripts/install-tools.sh`.
test('a real circuit is rebuilt and matches the deployed key', async ({ page }) => {
  test.skip(process.env['E2E_REBUILD'] !== '1', 'set E2E_REBUILD=1 to run a real build');
  test.setTimeout(270_000);
  await page.goto('/submit');
  await page.getByRole('button', { name: 'Paste a vkscope.json instead' }).click();
  await page.getByLabel('Manifest').fill(readFileSync('../../docs/examples/loot.vkscope.json', 'utf8'));
  await page.getByRole('button', { name: 'Submit circuit' }).click();
  await expect(page).toHaveURL(/\/submission\//);
  await expect(page.getByRole('heading', { name: 'Build log' })).toBeVisible({ timeout: 240_000 });
  if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/submission.png`, fullPage: true });
  await page.goto(`/contract/mainnet/${LOOT}`);
  await expect(page.getByText('We rebuilt a published circuit and got the same key.')).toBeVisible();
  const badge = await page.request.get(`/badge/mainnet/${LOOT}.svg`);
  expect(await badge.text()).toContain('yes, ledger');
  if (process.env['SHOTS'])
    await page.screenshot({ path: `${process.env['SHOTS']}/contract-matched.png`, fullPage: true });
});
