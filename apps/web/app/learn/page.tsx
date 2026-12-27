import type { Metadata } from 'next';
import Link from 'next/link';
import { Status } from '@/components/parts';

export const metadata: Metadata = { title: 'Learn' };

export default function Learn() {
  return (
    <>
      <h1>How to read a report</h1>
      <h2>Proofs and keys</h2>
      <p>A zero-knowledge proof shows that a statement is true without showing the private details. For example: “I know the secret for one of these deposits.” The rules of the statement are written as a <strong>circuit</strong>.</p>
      <p>A contract does not see the circuit. It holds a <strong>verifying key</strong>, a small set of numbers made from the circuit. The key decides which proofs the contract accepts. With a different key, the same contract would accept different proofs.</p>
      <p>So three questions matter: which circuit made this key, how was it made, and who can replace it?</p>
      <h2>Setup</h2>
      <p>Groth16 keys need secret random numbers. Anyone who still knows them can forge proofs. In a <strong>ceremony</strong>, several people each add their own secret and delete it. One honest person is enough.</p>
      <ul>
        <li>Phase 1 is shared by many projects. We compare a key with public ceremonies.</li>
        <li>Phase 2 is for one circuit. If it was skipped, anyone can forge proofs.</li>
      </ul>
      <p>UltraHonk and RISC Zero have no phase 2 for each circuit.</p>
      <h2>The three marks</h2>
      <dl className="facts">
        <dt><Status value="proven" /></dt><dd>We computed it from public data, and you can repeat the steps.</dd>
        <dt><Status value="claimed" /></dt><dd>The project says so. We did not confirm it.</dd>
        <dt><Status value="unknown" /></dt><dd>We could not find out, and we say why. It is not a failure.</dd>
      </dl>
      <h2>What a report cannot tell you</h2>
      <p>A matching key means the published circuit made it. The circuit can still have bugs, and the contract can still use the result badly. We never call a contract safe. <Link href="/limits">All limits</Link></p>
    </>
  );
} // prettier-ignore
