import type { Classification } from './classify.js';
import type { CheckResult } from './checks.js';
import { TOOL_NAME, TOOL_VERSION } from './config.js';

export const STANDING_NOTES = [
  'A matching key does not mean the circuit is free of bugs.',
  'An unknown is not a failure, and a missing match is not evidence of wrongdoing.',
] as const;

export interface Report {
  schema: 1;
  tool: { name: string; version: string };
  network: string;
  contract: string | null;
  wasmHash: string;
  /** Ledger the data was read at, or null for a local file. */
  ledger: number | null;
  classification: Classification;
  keys: { hash: string; system: string; curve: string; location: string; path: string; publicInputs: number | null }[];
  checks: CheckResult[];
  notes: readonly string[];
}

export const makeReport = (r: Omit<Report, 'schema' | 'tool' | 'notes'>): Report => ({
  schema: 1,
  tool: { name: TOOL_NAME, version: TOOL_VERSION },
  ...r,
  notes: STANDING_NOTES,
});

export const hasCritical = (r: Pick<Report, 'checks'>): boolean => r.checks.some((c) => c.finding === 'critical');

/**
 * The version that may be shown in public. A critical mainnet finding is withheld until a person has
 * reviewed it: the page says "under review" and gives nothing that points to the problem.
 */
export function publicReport(
  r: Report,
  reviewed: boolean,
): Report | { underReview: true; network: string; contract: string | null } {
  if (r.network === 'mainnet' && hasCritical(r) && !reviewed) {
    return { underReview: true, network: r.network, contract: r.contract };
  }
  return r;
}

const MARK: Record<string, string> = {
  proven: 'PROVEN',
  claimed: 'CLAIMED',
  unknown: 'UNKNOWN',
  'not-applicable': 'N/A',
};
const FINDING: Record<string, string> = {
  critical: ' (critical)',
  mismatch: ' (does not match)',
  notice: ' (notice)',
  expected: '',
};

export function toMarkdown(r: Report): string {
  const lines = [
    `# ${r.contract ?? r.wasmHash}`,
    '',
    `- Network: ${r.network}`,
    `- Wasm: \`${r.wasmHash}\``,
    `- Ledger: ${r.ledger ?? 'not applicable'}`,
    `- Type: ${r.classification.kind} (${r.classification.confidence} confidence)`,
    ...r.classification.reasons.map((x) => `  - ${x}`),
    '',
    '| Check | Status | Result |',
    '| --- | --- | --- |',
    ...r.checks.map(
      (c) =>
        `| ${c.id} ${c.title} | ${MARK[c.status]}${FINDING[c.finding ?? 'expected']} | ${c.summary.replaceAll('|', '\\|')} |`,
    ),
    '',
    ...r.notes.map((n) => `> ${n}`),
  ];
  return lines.join('\n') + '\n';
}

export function toText(r: Report): string {
  const lines = [
    `${r.contract ?? 'Local file'}  ${r.network}${r.ledger ? `  ledger ${r.ledger}` : ''}`,
    `Wasm ${r.wasmHash}`,
    `Type ${r.classification.kind} (${r.classification.confidence} confidence)`,
    ...r.classification.reasons.map((x) => `  - ${x}`),
    '',
  ];
  for (const c of r.checks) {
    lines.push(`${c.id}  ${MARK[c.status]}${FINDING[c.finding ?? 'expected']}  ${c.title}`);
    lines.push(`        ${c.summary}`);
    if (c.keyHash) lines.push(`        Key ${c.keyHash.slice(0, 16)}`);
  }
  lines.push('', ...r.notes);
  return lines.join('\n') + '\n';
}

/** 0 nothing wrong found, 1 a proven failure, 3 inconclusive. Tool failure (2) is raised by the caller. */
export function exitCode(r: Report): 0 | 1 | 3 {
  if (r.checks.some((c) => c.finding === 'critical' || c.finding === 'mismatch')) return 1;
  return r.checks.some((c) => c.status === 'unknown') ? 3 : 0;
}
