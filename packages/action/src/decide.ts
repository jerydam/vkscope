import type { RebuildResult, Report } from '@vkscope/core';

export type Outcome = 'match' | 'mismatch' | 'unknown';
export interface Decision {
  outcome: Outcome;
  reason: string;
}

/** Compares the rebuilt key with the one the project committed in `vkscope.json`. */
export function againstCommitted(r: RebuildResult): Decision {
  const want = r.manifest.keyHash;
  if (!want) return { outcome: 'unknown', reason: 'The manifest has no `keyHash` to compare with.' };
  if (r.problem?.kind === 'unknown') return { outcome: 'unknown', reason: r.problem.reason };
  if (r.problem) return { outcome: 'mismatch', reason: r.problem.reason };
  if (!r.keyHash) return { outcome: 'unknown', reason: 'No key was made.' };
  return r.keyHash === want
    ? { outcome: 'match', reason: `The circuit still gives key \`${want}\`.` }
    : { outcome: 'mismatch', reason: `The circuit gives key \`${r.keyHash}\`, but the manifest says \`${want}\`.` };
}

/** Reads the answer about the deployed key from a report that includes the rebuild. */
export function againstDeployed(report: Report): Decision {
  const critical = report.checks.find((c) => c.finding === 'critical');
  if (critical) return { outcome: 'mismatch', reason: critical.summary };
  const c = report.checks.find((x) => x.id === 'VKS005');
  if (!c || c.status !== 'proven') return { outcome: 'unknown', reason: c?.summary ?? 'The key was not compared.' };
  return { outcome: c.finding === 'mismatch' ? 'mismatch' : 'match', reason: c.summary };
}

export const TITLES: Record<Outcome, string> = {
  match: 'The key matches',
  mismatch: 'The key does not match',
  unknown: 'We could not tell if the key matches',
};
/** Unknown fails by default, so a broken setup is not mistaken for a pass. */
export const exitCode = (o: Outcome, allowUnknown: boolean): number =>
  o === 'match' ? 0 : o === 'mismatch' ? 1 : allowUnknown ? 0 : 3;
