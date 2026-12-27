import type { CheckResult, Report } from '@vkscope/core';

export const KINDS: Record<string, string> = {
  'groth16-verifier': 'Groth16 verifier',
  'ultrahonk-verifier': 'UltraHonk verifier',
  'risc0-verifier': 'RISC Zero verifier',
  'verifier-caller': 'Relies on another verifier',
  'other-pairing': 'Other pairing use, not ZK',
  unclassified: 'Unclassified',
  none: 'No proof-related functions',
};
export const ZK_KINDS = ['groth16-verifier', 'ultrahonk-verifier', 'risc0-verifier'];
export const isZk = (kind: string): boolean => ZK_KINDS.includes(kind);
export const kindName = (kind: string): string => KINDS[kind] ?? kind;
export const curveName = (c: string): string => ({ bn254: 'BN254', 'bls12-381': 'BLS12-381' })[c] ?? c;
export const short = (id: string): string => `${id.slice(0, 8)}…${id.slice(-6)}`;
export const number = (n: number): string => n.toLocaleString('en-GB');
export const date = (d: Date | string): string =>
  new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';

export const SECTIONS = [
  { id: 'key', title: 'Verifying key', checks: ['VKS001', 'VKS012', 'VKS009', 'VKS011'] },
  { id: 'circuit', title: 'Circuit and source', checks: ['VKS005', 'VKS010'] },
  { id: 'setup', title: 'Setup', checks: ['VKS002', 'VKS003', 'VKS004'] },
  { id: 'control', title: 'Who can change it', checks: ['VKS006', 'VKS007'] },
  { id: 'history', title: 'History', checks: ['VKS008'] },
] as const;

const pick = (r: Report, id: string) => r.checks.filter((c) => c.id === id);
const all = (cs: CheckResult[], status: string, finding?: string) =>
  cs.length > 0 && cs.every((c) => c.status === status && (finding === undefined || c.finding === finding));

/** A few plain sentences. Each repeats what a check below established, and says when something is unknown. */
export function summary(r: Report, archival: 'live' | 'archived'): string[] {
  const out: string[] = [];
  const { kind, curves, confidence } = r.classification;
  if (!isZk(kind)) {
    out.push(
      kind === 'verifier-caller' ? 'This contract takes a proof but does not check it itself. It appears to rely on another contract. We inferred this from its interface.'
      : kind === 'other-pairing' ? 'This contract uses pairing functions for something other than ZK proofs, such as signatures or randomness.'
      : 'We could not tell what this contract uses its cryptographic functions for.',
    ); // prettier-ignore
  } else {
    out.push(
      `This contract checks ${kindName(kind).replace(' verifier', '')} proofs on ${curves.map(curveName).join(' and ')} (${confidence} confidence).`,
    );
  }
  if (archival === 'archived')
    out.push('It is archived, so it cannot be called until someone restores it. Anyone can do that.');
  if (!isZk(kind)) return out;
  const n = new Set(r.keys.map((k) => k.hash)).size;
  out.push(
    n === 0
      ? 'We could not read a verifying key.'
      : `We read ${n === 1 ? 'its verifying key' : `${n} verifying keys`}.`,
  );
  if (pick(r, 'VKS002').some((c) => c.finding === 'critical'))
    out.push('A key has a setup problem that lets anyone forge proofs for it.');
  const circuit = pick(r, 'VKS005')[0];
  out.push(
    circuit?.status === 'proven' && circuit.finding === 'expected'
      ? 'We rebuilt a published circuit and got the same key.'
      : 'We do not know which published circuit the key belongs to.',
  );
  const [key, code] = [pick(r, 'VKS006'), pick(r, 'VKS007')];
  if (all(key, 'proven', 'expected')) out.push('The key cannot be replaced.');
  else if (all(code, 'proven', 'expected'))
    out.push('The code cannot be upgraded. Whether the key can be replaced is unknown.');
  else out.push('It may be possible to change the key or the code. See below for what the ledger shows.');
  return out;
}

export const STALE_HOURS = 24;
export const isStale = (checkedAt: Date): boolean => Date.now() - checkedAt.getTime() > STALE_HOURS * 3_600_000;
