import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { loadPublicReport } from '@vkscope/db';
import { Check, ContractLink, Message } from '@/components/parts';
import { CONTRACT, NETWORK } from '@/lib/api';
import { callsFor, submissionsFor } from '@/lib/queries';
import { accounts, db, siteUrl } from '@/lib/server';
import { date, isStale, isZk, kindName, number, SECTIONS, short, STALE_HOURS, summary } from '@/lib/text';

type Props = { params: Promise<{ network: string; id: string }> };
const load = cache((network: string, id: string) => loadPublicReport(db(), network, id));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { network, id } = await params;
  return { title: `${short(id)} on ${network}` };
}

const EVENTS: Record<string, string> = { 'first-seen': 'First seen', key: 'Key changed', code: 'Code changed', control: 'Possible controllers changed', archival: 'Archive status changed' }; // prettier-ignore
const value = (v: unknown): string => {
  if (v === null) return '';
  if (Array.isArray(v)) return v.map((x) => String(x).slice(0, 16)).join(', ') || 'none';
  if (typeof v === 'object') return 'withheld' in v ? 'withheld while under review' : '';
  return String(v).slice(0, 16);
};

export default async function Contract({ params }: Props) {
  const { network, id } = await params;
  if (!NETWORK.test(network) || !CONTRACT.test(id)) notFound();
  const view = await load(network, id);
  if (!view) {
    return (
      <>
        <h1>Not in the census</h1>
        <p className="mono">{id}</p>
        <p>
          On {network} we know no contract with this ID that uses the functions a ZK verifier needs. It may be newer than the last census, on the
          other network, or not a verifier. You can check it now:
        </p>
        <pre tabIndex={0}><code>{`vkscope inspect ${id} --network ${network}`}</code></pre>
      </>
    );
  }
  const heading = (
    <>
      <p className="soft">Contract on {network}</p>
      <h1 className="mono">{id}</h1>
    </>
  );
  if ('underReview' in view) {
    return (
      <>
        {heading}
        <Message><p>This contract is under review. We will show its report when the review is finished. <Link href="/methodology#review">Why we review some results first</Link></p></Message>
      </>
    );
  }
  const { report: r, events } = view;
  const [calls, submissions] = await Promise.all([callsFor(db(), network, id), submissionsFor(db(), network, id)]);
  const several = new Set(r.keys.map((k) => k.hash)).size > 1;
  const zk = isZk(r.classification.kind);
  return (
    <>
      {heading}
      {isStale(view.checkedAt) && (
        <Message problem><p>We last read this contract more than {STALE_HOURS} hours ago. It may have changed since.</p></Message>
      )}
      <p>{summary(r, view.archival).join(' ')}</p>
      <p><strong>A matching key does not mean the circuit is free of bugs. An unknown is not a failure.</strong></p>
      <p className="soft small">
        Read at ledger {number(r.ledger ?? 0)}, {date(view.checkedAt)}. {accounts() && <><Link href={`/watches?network=${network}&contract=${id}`}>Watch for changes</Link>{' · '}</>}
        <Link href={`/submit?network=${network}&contract=${id}`}>Submit its circuit</Link>{' · '}
        <Link href={`/corrections?network=${network}&contract=${id}`}>Report a mistake</Link>
      </p>

      {r.keys.length > 0 && (
        <>
          <h2>Keys</h2>
          <div className="scroll wide">
            <table className="cards">
              <thead><tr><th scope="col">Key hash</th><th scope="col">Location</th><th scope="col" className="num">Public inputs</th></tr></thead>
              <tbody>
                {r.keys.map((k) => (
                  <tr key={k.hash + k.path}>
                    <th scope="row"><Link className="mono" href={`/key/${k.hash}`}>{k.hash}</Link></th>
                    <td data-label="Location">{k.location === 'wasm-data' ? 'in the code' : k.location}, <span className="mono">{k.path}</span></td>
                    <td data-label="Public inputs" className="num">{k.publicInputs ?? 'unknown'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {SECTIONS.map((s) => {
        const checks = r.checks.filter((c) => (s.checks as readonly string[]).includes(c.id));
        if (checks.length === 0 || (!zk && s.id !== 'control' && s.id !== 'history')) return null;
        return (
          <section key={s.id} className="wide" aria-labelledby={s.id}>
            <h2 id={s.id}>{s.title}</h2>
            {checks.map((c, i) => <Check key={c.id + i} check={c} several={several} />)}
            {s.id === 'circuit' && submissions.length > 0 && (
              <>
                <h3>Submitted circuits</h3>
                <p className="small">Anyone can submit one. A circuit that does not match may simply be the wrong one, and is not evidence of wrongdoing.</p>
                <ul>
                  {submissions.map((x) => (
                    <li key={x.id}>
                      <Link href={`/submission/${x.id}`}>{x.manifest.repository.replace('https://github.com/', '')} at {x.manifest.commit.slice(0, 8)}</Link>, {date(x.createdAt)}: {x.withheld ? 'under review' : x.status}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {s.id === 'history' && (
              <div className="scroll">
                <table className="cards">
                  <thead><tr><th scope="col">Event</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Ledgers</th></tr></thead>
                  <tbody>
                    {events.toReversed().map((e) => (
                      <tr key={e.id}>
                        <th scope="row">{EVENTS[e.kind] ?? e.kind}</th>
                        <td data-label="Before" className="mono">{value(e.before)}</td>
                        <td data-label="After" className="mono">{e.kind === 'first-seen' ? '' : value(e.after)}</td>
                        <td data-label="Ledgers">{e.kind === 'first-seen' ? number(e.to_ledger) : `${number(e.from_ledger)} to ${number(e.to_ledger)}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}

      <h2>Contracts it works with</h2>
      {calls.observed.length === 0 && calls.inferred.length === 0 && <p>We have seen none. We only see calls made since we started watching.</p>}
      {calls.observed.length > 0 && (
        <>
          <p>Seen in successful transactions. The first contract is the one the transaction called, and it may reach the verifier through others.</p>
          <div className="scroll wide">
            <table className="cards">
              <thead><tr><th scope="col">Called</th><th scope="col">Verifier used</th><th scope="col" className="num">Transactions</th><th scope="col">Last one</th></tr></thead>
              <tbody>
                {calls.observed.map((c) => (
                  <tr key={c.entry + c.verifier}>
                    <th scope="row"><ContractLink network={network} id={c.entry} /></th>
                    <td data-label="Verifier">{c.entry === c.verifier ? 'called directly' : <ContractLink network={network} id={c.verifier} />}</td>
                    <td data-label="Transactions" className="num">{number(c.calls)}</td>
                    <td data-label="Last one">ledger {number(c.lastLedger)}, <span className="mono">{c.lastTransaction.slice(0, 12)}…</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {calls.inferred.length > 0 && (
        <>
          <p>Named in its storage. This is a guess: a stored address does not prove a call.</p>
          <ul>{calls.inferred.map((c) => <li key={c}><ContractLink network={network} id={c} /></li>)}</ul>
        </>
      )}

      <h2>Technical details</h2>
      <dl className="facts">
        <dt>Type</dt><dd>{kindName(r.classification.kind)}, {r.classification.confidence} confidence</dd>
        <dt>Why</dt><dd>{r.classification.reasons.join('. ')}</dd>
        <dt>Wasm SHA-256</dt><dd className="mono">{r.wasmHash}</dd>
        <dt>State</dt><dd>{view.archival}</dd>
        <dt>Data</dt><dd><a href={`/api/v1/contracts/${network}/${id}`}>JSON report</a></dd>
      </dl>
      {zk && (
        <details>
          <summary>Badge for your README</summary>
          <p>It states one fact, links here, and turns to “unknown” if the fact stops being proven or our data is older than {STALE_HOURS} hours.</p>
          <pre tabIndex={0}><code>{`[![Key matches circuit](${siteUrl()}/badge/${network}/${id}.svg?fact=circuit)](${siteUrl()}/contract/${network}/${id})`}</code></pre>
          <p className="small">Other facts: <code>key</code> (can the key be replaced) and <code>code</code> (can the code be upgraded).</p>
        </details>
      )}
    </>
  );
} // prettier-ignore
