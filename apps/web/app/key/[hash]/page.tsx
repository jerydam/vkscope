import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ContractLink } from '@/components/parts';
import { HASH } from '@/lib/api';
import { contractsWithKey } from '@/lib/queries';
import { db } from '@/lib/server';
import { curveName, kindName, number } from '@/lib/text';

export const metadata: Metadata = { title: 'Verifying key' };

export default async function Key({ params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  if (!HASH.test(hash)) notFound();
  const rows = await contractsWithKey(db(), hash);
  const [first] = rows;
  return (
    <>
      <p className="soft">Verifying key</p>
      <h1 className="mono">{hash}</h1>
      {!first ? (
        <p>We know no contract with this key. If this is a Wasm hash, search for the contract ID instead.</p>
      ) : (
        <>
          <p>
            {first.system === 'groth16' ? 'Groth16' : first.system === 'ultrahonk' ? 'UltraHonk' : 'RISC Zero'} key on {curveName(first.curve)}
            {first.publicInputs === null ? '' : ` with ${first.publicInputs} public inputs`}. Contracts with the same key accept proofs of the same circuit.
          </p>
          <div className="scroll wide">
            <table className="cards">
              <caption>{rows.length === 200 ? 'The newest 200 contracts' : `${rows.length} contract${rows.length === 1 ? '' : 's'}`}</caption>
              <thead><tr><th scope="col">Contract</th><th scope="col">Network</th><th scope="col">Type</th><th scope="col">State</th><th scope="col" className="num">Last changed</th></tr></thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.network + c.id + c.path}>
                    <th scope="row"><ContractLink network={c.network} id={c.id} /></th>
                    <td>{c.network}</td><td>{kindName(c.kind)}</td><td>{c.archival}</td>
                    <td className="num" data-label="Last changed">ledger {number(c.ledger)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
} // prettier-ignore
