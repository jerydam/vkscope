import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Limits' };

export default function Limits() {
  return (
    <>
      <h1>What this site can miss</h1>
      <h2>Finding contracts</h2>
      <ul>
        <li>A contract that does its own pairing arithmetic, without Stellar’s built-in functions, is not found.</li>
        <li>New contracts appear after the next daily census.</li>
        <li>Some contracts stay unclassified. We do not count them as verifiers.</li>
      </ul>
      <h2>Reading keys</h2>
      <ul>
        <li>We read keys in storage and in code when their layout is one we know. When a layout is ambiguous, we say unknown.</li>
        <li>Keys in persistent storage are read once a day, because Stellar RPC cannot list them.</li>
        <li>Keys passed by callers are seen only in direct calls.</li>
      </ul>
      <h2>Setup and circuits</h2>
      <ul>
        <li>We know a few public ceremonies. A key from another one shows as unknown.</li>
        <li>A transcript shows how many contributions there were. It cannot show that people were independent or deleted their secrets.</li>
        <li>A matching key says nothing about bugs in the circuit or the contract.</li>
        <li>Circuits that need other compiler versions, or are too large for our worker, stay unknown.</li>
      </ul>
      <h2>Control</h2>
      <ul>
        <li>Code that can reach an upgrade function shows that upgrades are possible. It does not show who may do it.</li>
        <li>Addresses in storage are candidates, not proven controllers.</li>
      </ul>
      <h2>Changes and calls</h2>
      <ul>
        <li>A change that is undone between two readings is missed.</li>
        <li>Calls come from mainnet ledgers since we started watching. There is no public file of testnet ledgers that we use.</li>
      </ul>
    </>
  );
} // prettier-ignore
