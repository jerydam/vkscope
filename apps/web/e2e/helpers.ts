import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';

export const DATABASE_URL = 'postgres://postgres:postgres@127.0.0.1:3952/postgres';
export const mailDir = join(resolve(process.env['E2E_DIR'] ?? '../../.local/e2e'), 'mail');
export const LOOT = 'CBYK5HUBYYZ4X7ZK2DPDS3Y7VK2WD7QXM4V7UUJMSHFMFMRFBP7RW6RJ';

export function mailTo(to: string): { subject: string; text: string }[] {
  mkdirSync(mailDir, { recursive: true });
  return readdirSync(mailDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(mailDir, f), 'utf8')) as { to: string; subject: string; text: string })
    .filter((m) => m.to === to);
}

export async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByText('We sent a sign-in link')).toBeVisible();
  const link = /http:\S+/.exec(mailTo(email).at(-1)!.text)![0];
  await page.goto(link);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Watch list' })).toBeVisible();
}
