import type { Metadata } from 'next';
import Link from 'next/link';
import { CircuitForm } from '@/components/circuit-form';
import { single, type Query } from '@/components/fields';

export const metadata: Metadata = { title: 'Submit a circuit' };

export default async function Submit({ searchParams }: { searchParams: Query }) {
  const p = await searchParams;
  return (
    <>
      <h1>Submit a circuit</h1>
      <p>
        We compile the published source and compare the key with the one in the contract. The result is public, with the
        full build log. We use Circom 2.2.3, or Nargo 1.1.0 with Barretenberg 6.1.0.{' '}
        <Link href="/methodology#circuits">How builds run</Link>
      </p>
      <CircuitForm network={single(p['network'])} contract={single(p['contract'])} />
    </>
  );
}
