import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Manifest, RebuildResult, Report } from '@vkscope/core';
import { describe, expect, it } from 'vitest';
import { againstCommitted, againstDeployed, exitCode } from '../src/decide.js';

const key = 'a'.repeat(64);
const result = (r: Partial<RebuildResult>, keyHash: string | undefined = key) =>
  ({ manifest: { keyHash } as Manifest, keyHash: key, problem: null, ...r }) as RebuildResult;
const report = (...checks: object[]) => ({ checks }) as unknown as Report;

describe('decisions', () => {
  it('compares with the committed key', () => {
    expect(againstCommitted(result({})).outcome).toBe('match');
    expect(againstCommitted(result({ keyHash: 'b'.repeat(64) })).outcome).toBe('mismatch');
    expect(againstCommitted(result({ problem: { kind: 'wrong-circuit', reason: 'x' } })).outcome).toBe('mismatch');
    expect(againstCommitted(result({ keyHash: null, problem: { kind: 'unknown', reason: 'x' } })).outcome).toBe(
      'unknown',
    );
    expect(againstCommitted({ ...result({}), manifest: {} as Manifest }).outcome).toBe('unknown');
  });
  it('compares with the deployed key', () => {
    const c = (status: string, finding: string | null) => report({ id: 'VKS005', status, finding, summary: '' });
    expect(againstDeployed(c('proven', 'expected')).outcome).toBe('match');
    expect(againstDeployed(c('proven', 'mismatch')).outcome).toBe('mismatch');
    expect(againstDeployed(c('unknown', null)).outcome).toBe('unknown');
    expect(againstDeployed(report()).outcome).toBe('unknown');
    expect(
      againstDeployed(
        report(
          { id: 'VKS002', finding: 'critical', summary: '' },
          { id: 'VKS005', status: 'proven', finding: 'expected' },
        ),
      ).outcome,
    ).toBe('mismatch');
  });
  it('fails on unknown unless told otherwise', () => {
    expect([
      exitCode('match', false),
      exitCode('mismatch', true),
      exitCode('unknown', false),
      exitCode('unknown', true),
    ]).toEqual([0, 1, 3, 0]);
  });
});

it('passes no input into a shell script and pins other actions', () => {
  const yml = readFileSync(new URL('../action.yml', import.meta.url), 'utf8');
  for (const block of yml.split(/\n\s+run: /).slice(1)) expect(block.split(/\n {4}- /)[0]).not.toContain('${{');
  for (const [, ref] of yml.matchAll(/uses: \S+@(\S+)/g)) expect(ref).toMatch(/^[0-9a-f]{40}$/);
});

it('reports its own failure as 2, not as a mismatch', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'action-'));
  const main = new URL('../dist/main.js', import.meta.url).pathname;
  try {
    execFileSync(process.execPath, [main], {
      env: { PATH: process.env['PATH'], GITHUB_WORKSPACE: cwd },
      encoding: 'utf8',
    });
    expect.unreachable();
  } catch (e) {
    expect(e).toMatchObject({ status: 2, stdout: expect.stringContaining('::error title=vkscope failed::') });
  }
});
