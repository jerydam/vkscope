import { createHmac, timingSafeEqual } from 'node:crypto';

export interface ChangeEvent {
  id: number;
  network: string;
  contract: string;
  kind: string;
  before: unknown;
  after: unknown;
  fromLedger: number;
  toLedger: number;
}

const TITLES: Record<string, string> = {
  key: 'The verifying key changed',
  code: 'The code changed',
  control: 'The addresses that may control it changed',
  archival: 'The archive status changed',
};
export const title = (e: Pick<ChangeEvent, 'kind'>): string => TITLES[e.kind] ?? 'Something changed';

const show = (v: unknown): string =>
  v && typeof v === 'object' && 'withheld' in v
    ? 'withheld while under review'
    : Array.isArray(v) ? v.join(', ') || 'none' : String(v); // prettier-ignore

export function changeEmail(e: ChangeEvent, site: string, unsubscribeUrl: string) {
  const when =
    e.fromLedger === e.toLedger ? `in ledger ${e.toLedger}` : `between ledgers ${e.fromLedger} and ${e.toLedger}`;
  return {
    subject: `${title(e)}: ${e.contract.slice(0, 6)}…${e.contract.slice(-4)} on ${e.network}`,
    text: [
      `${title(e)} ${when}.`,
      '',
      `Contract: ${e.contract}`,
      `Network: ${e.network}`,
      `Before: ${show(e.before)}`,
      `After: ${show(e.after)}`,
      '',
      'A change can be a planned update. Ask the project if you did not expect it.',
      '',
      `Details: ${site}/contract/${e.network}/${e.contract}`,
      `Stop these emails: ${unsubscribeUrl}`,
    ].join('\n'),
  };
}

export const unsubscribeToken = (watchId: string, secret: string): string =>
  createHmac('sha256', secret).update(`unsubscribe:${watchId}`).digest('base64url');
export function checkUnsubscribe(watchId: string, token: string, secret: string): boolean {
  const [a, b] = [Buffer.from(unsubscribeToken(watchId, secret)), Buffer.from(token)];
  return a.length === b.length && timingSafeEqual(a, b);
}
