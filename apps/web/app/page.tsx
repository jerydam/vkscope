import Link from 'next/link';
import { Search } from '@/components/parts';
import { stats } from '@/lib/queries';
import { db } from '@/lib/server';
import { number } from '@/lib/text';

export default async function Home() {
  const all = await stats(db());
  return (
    <>
      <h1>What can be proven about the ZK verifiers on Stellar</h1>
      <p>
        A verifying key decides which proofs a contract accepts. For each verifier we show its key, whether it matches a
        published circuit, how it was set up, and who can change it. Every line is proven, claimed or unknown.
      </p>
      <Search />
      <div className="counts wide">
        {all.map((n) => (
          <div key={n.network}>
            <strong>{n.ledger === null ? 'Not counted yet' : number(n.live)}</strong>
            live ZK verifiers on {n.network}
            <br />
            <span className="soft">
              {n.ledger === null
                ? 'No census has run'
                : `Key read from ${number(n.liveWithKey)}. ${number(n.archived)} more are archived. Census at ledger ${number(n.ledger)}.`}
            </span>
          </div>
        ))}
      </div>
      <p>
        <Link href="/explorer">Browse all verifiers</Link> or read <Link href="/limits">what this census can miss</Link>
        .
      </p>
    </>
  );
}
