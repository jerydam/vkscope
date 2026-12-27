import type { ContractView } from '@vkscope/db';
import { isStale } from './text';

export const BADGES = {
  circuit: 'key matches circuit',
  key: 'key replaceable',
  code: 'code upgradeable',
} as const;
export type BadgeName = keyof typeof BADGES;

/** States one fact. Anything old, withheld or unproven is "unknown". */
export function badgeValue(name: BadgeName, view: ContractView | { underReview: true } | null): string {
  if (!view || 'underReview' in view || isStale(view.checkedAt)) return 'unknown';
  const checks = view.report.checks.filter((c) => c.id === { circuit: 'VKS005', key: 'VKS006', code: 'VKS007' }[name]);
  const proven = checks.length > 0 && checks.every((c) => c.status === 'proven' && c.finding === 'expected');
  if (!proven) return 'unknown';
  if (name !== 'circuit') return 'no';
  // Several keys, but the match covers one.
  if (new Set(view.report.keys.map((k) => k.hash)).size > 1) return 'one of several keys';
  return `yes, ledger ${view.report.ledger}`;
}

const escape = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function badgeSvg(label: string, value: string): string {
  const width = (s: string) => Math.ceil(s.length * 6.6) + 16;
  const [a, b] = [width(label), width(value)];
  const text = (x: number, s: string, w: number) => `<text x="${x}" y="14" textLength="${w - 16}">${escape(s)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${a + b}" height="20" role="img" aria-label="${escape(`${label}: ${value}`)}"><title>${escape(`${label}: ${value}`)}</title><path fill="#26323a" d="M0 0h${a}v20H0z"/><path fill="${value === 'unknown' ? '#5d666c' : '#1f5a86'}" d="M${a} 0h${b}v20H${a}z"/><g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">${text(8, label, a)}${text(a + 8, value, b)}</g></svg>`;
}
