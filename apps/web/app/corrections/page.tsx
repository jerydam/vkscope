import type { Metadata } from 'next';
import { ContractFields, Field, single, type Query } from '@/components/fields';
import { ActionForm } from '@/components/form';
import { sendCorrection } from '@/lib/actions';

export const metadata: Metadata = { title: 'Corrections' };

export default async function Corrections({ searchParams }: { searchParams: Query }) {
  const p = await searchParams;
  return (
    <>
      <h1>Corrections</h1>
      <p>Tell us if a result about a contract is wrong. A person reads every report. If you are right, we fix the rule for every contract, not just the one page.</p>
      <p><strong>Do not use this form for a security problem in someone else’s contract.</strong> Contact that project first.</p>
      <ActionForm action={sendCorrection} submit="Send report" hideWhenDone>
        <ContractFields network={single(p['network'])} contract={single(p['contract'])} />
        <div className="field">
          <label htmlFor="message">What is wrong, and how can we check it?</label>
          <textarea id="message" name="message" rows={7} required minLength={20} maxLength={5000} />
        </div>
        <Field name="contact" label="How can we reach you?" hint="Only used to answer you. Never shown." max={320} />
      </ActionForm>
    </>
  );
} // prettier-ignore
