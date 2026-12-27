import type { Metadata } from 'next';
import Link from 'next/link';
import { ContractLink, Message } from '@/components/parts';
import { FILTER_VALUES, listContracts, readFilters, type Filters } from '@/lib/queries';
import { db } from '@/lib/server';
import { curveName, kindName, number } from '@/lib/text';

export const metadata: Metadata = { title: 'Explorer' };

const NAMES: Record<string, string> = {
  zk: 'All ZK verifiers', all: 'All', mainnet: 'Mainnet', testnet: 'Testnet', live: 'Live', archived: 'Archived', yes: 'Key read', no: 'No key read', '': 'Any',
}; // prettier-ignore
const LABELS = { network: 'Network', kind: 'Type', curve: 'Curve', archival: 'State', key: 'Key' } as const;
const optionName = (name: string, v: string) =>
  name === 'kind' && v === 'all'
    ? 'Everything we looked at'
    : (NAMES[v] ?? (name === 'curve' ? curveName(v) : kindName(v)));

export default async function Explorer({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const p = await searchParams;
  const get = (n: string) => (typeof p[n] === 'string' ? p[n] : null);
  const f = readFilters(get);
  const { total, rows, next } = await listContracts(db(), f, get('cursor'), 50);
  const link = (change: Partial<Filters>, cursor?: string) =>
    `/explorer?${new URLSearchParams({ ...f, ...change, ...(cursor ? { cursor } : {}) })}`;
  return (
    <>
      <h1>Explorer</h1>
      <p>Newest first, by the last ledger that changed the contract. The order says nothing about quality or risk.</p>
      <form className="filters wide">
        {(Object.keys(LABELS) as (keyof typeof LABELS)[]).map((name) => (
          <div key={name}>
            <label htmlFor={name}>{LABELS[name]}</label>
            <select id={name} name={name} defaultValue={f[name]} key={f[name]}>
              {FILTER_VALUES[name].map((v) => (
                <option key={v} value={v}>{optionName(name, v)}</option>
              ))}
            </select>
          </div>
        ))}
        <div className="grow">
          <label htmlFor="q">Project or contract ID</label>
          <input id="q" name="q" defaultValue={f.q} maxLength={100} />
        </div>
        <button>Apply</button>
      </form>
      {rows.length === 0 ? (
        <Message>
          <p>Nothing matches. {f.network === 'mainnet' && <Link href={link({ network: 'testnet' })}>Look on testnet instead</Link>}</p>
        </Message>
      ) : (
        <div className="scroll wide">
          <table className="cards">
            <caption>{number(total)} contracts</caption>
            <thead>
              <tr>
                <th scope="col">Contract</th><th scope="col">Type</th><th scope="col">Curve</th><th scope="col">Keys read</th><th scope="col">Source (claimed)</th><th scope="col">State</th><th scope="col" className="num">Last changed</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <th scope="row"><ContractLink network={c.network} id={c.id} /></th>
                  <td>{kindName(c.kind)}{c.underReview && ' (under review)'}</td>
                  <td data-label="Curve">{c.curves?.map(curveName).join(', ') || 'unknown'}</td>
                  <td data-label="Keys read">{c.underReview ? 'under review' : c.keyCount || 'none'}</td>
                  <td data-label="Source (claimed)">{c.sourceRepo?.replace(/^github:|^https:\/\/github\.com\//, '') ?? 'not named'}</td>
                  <td data-label="State">{NAMES[c.archival]}</td>
                  <td data-label="Last changed" className="num">ledger {number(c.lastModifiedLedger)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {next && <p><Link className="button" href={link({}, next)}>Next page</Link></p>}
    </>
  );
} // prettier-ignore
