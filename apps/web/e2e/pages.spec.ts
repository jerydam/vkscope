import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { LOOT } from './helpers';

const PAGES = ['/', '/explorer', '/explorer?q=nothing-matches-this', `/contract/mainnet/${LOOT}`, '/submit', '/learn', '/stats', '/methodology', '/limits', '/api-docs', '/privacy', '/corrections', '/sign-in', '/missing']; // prettier-ignore

for (const path of PAGES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${path} in ${colorScheme}: accessible, fits 360px, no script errors`, async ({ page }) => {
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && problems.push(m.text()));
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 360, height: 740 });
      await page.goto(path);
      for (const d of await page.locator('main details > summary').all()) await d.click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze(); // prettier-ignore
      expect(
        violations.map(
          (v) =>
            `${v.id}: ${v.nodes
              .map((n) => n.html)
              .join(' ')
              .slice(0, 300)}`,
        ),
      ).toEqual([]);
      expect(problems).toEqual([]);
      if (process.env['SHOTS']) {
        const name = path.replace(/\W+/g, '_').slice(0, 24);
        await page.screenshot({ path: `${process.env['SHOTS']}/${name}-${colorScheme}-360.png` });
        await page.setViewportSize({ width: 1200, height: 900 });
        await page.screenshot({ path: `${process.env['SHOTS']}/${name}-${colorScheme}-1200.png` });
      }
    });
  }
}

test('search leads to the right page', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Contract ID, project or key hash').fill(LOOT.toLowerCase());
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`/contract/mainnet/${LOOT}`);
  await page.locator('table a.mono').first().click();
  await expect(page).toHaveURL(/\/key\/[0-9a-f]{64}$/);
  await expect(page.locator(`a[href="/contract/mainnet/${LOOT}"]`)).toBeVisible();
});

test('a report never claims safety and always states its limit', async ({ page }) => {
  await page.goto(`/contract/mainnet/${LOOT}`);
  const text = (await page.locator('main').innerText()).toLowerCase();
  expect(text).toContain('a matching key does not mean the circuit is free of bugs');
  expect(text).not.toMatch(/\b(is safe|secure|audited|score)\b/);
});

test('explorer filters and pages without repeats', async ({ page }) => {
  await page.goto('/explorer?archival=all&kind=all');
  const ids = async () => page.locator('tbody th a').evaluateAll((a) => a.map((x) => x.getAttribute('title')));
  const first = await ids();
  await page.getByRole('link', { name: 'Next page' }).click();
  await expect(page).toHaveURL(/cursor=/);
  expect((await ids()).filter((x) => first.includes(x))).toEqual([]);
  await page.getByLabel('Type').selectOption('ultrahonk-verifier');
  await page.getByLabel('State').selectOption('live');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('caption')).toHaveText('7 contracts');
});

test('theme choice is kept', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.getByRole('button', { name: 'Dark theme' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('API: paging, errors, badge and headers', async ({ request }) => {
  const list = await (await request.get('/api/v1/contracts?limit=3')).json();
  expect(list.total).toBe(29);
  const second = await (await request.get(`/api/v1/contracts?limit=3&cursor=${list.next}`)).json();
  expect(second.contracts[0].id).not.toBe(list.contracts[0].id);
  expect((await request.get('/api/v1/contracts?limit=9999')).status()).toBe(400);
  expect((await request.get(`/api/v1/contracts/mainnet/${'C' + 'A'.repeat(55)}`)).status()).toBe(404);
  expect((await request.get('/api/v1/keys/nope')).status()).toBe(400);
  const badge = await request.get(`/badge/mainnet/${'C' + 'A'.repeat(55)}.svg`);
  expect(await badge.text()).toContain('unknown');
  const page = await request.get('/');
  expect(page.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
});
