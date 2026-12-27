import type { Metadata } from 'next';
import { stats } from '@/lib/queries';
import { db } from '@/lib/server';
import { isZk, kindName, number } from '@/lib/text';

export const metadata: Metadata = { title: 'Statistics' };

export default async function Stats() {
  const all = await stats(db());
  return (
    <>
      <h1>Statistics</h1>
      <p>Counts are of contracts, not projects. One project can have many, above all on testnet.</p>
      {all.map((n) => {
        const kinds = [...new Set(n.kinds.map((k) => k.kind))].sort((a, b) => Number(isZk(b)) - Number(isZk(a)));
        const count = (kind: string, state: string) => n.kinds.find((k) => k.kind === kind && k.archival === state)?.n ?? 0;
        return (
          <section key={n.network}>
            <h2>{n.network === 'mainnet' ? 'Mainnet' : 'Testnet'}</h2>
            {n.ledger === null ? <p>No census has run yet.</p> : (
              <>
                <div className="scroll">
                  <table>
                    <caption>Census at ledger {number(n.ledger)}</caption>
                    <thead><tr><th scope="col">Type</th><th scope="col" className="num">Live</th><th scope="col" className="num">Archived</th></tr></thead>
                    <tbody>
                      {kinds.map((k) => (
                        <tr key={k}><th scope="row">{kindName(k)}</th><td className="num">{number(count(k, 'live'))}</td><td className="num">{number(count(k, 'archived'))}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p>
                  A key was read from {number(n.liveWithKey)} of {number(n.live)} live ZK verifiers.{' '}
                  {n.coverage && `We read ${number(n.coverage.contracts)} contracts and ${number(n.coverage.wasmHashes)} Wasm files. ${number(n.coverage.wasmUnreadable.length)} files and ${number(n.coverage.contractsFailed.length)} contracts could not be read.`}
                </p>
              </>
            )}
          </section>
        );
      })}
    </>
  );
} // prettier-ignore
