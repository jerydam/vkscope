import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { single, type Query } from '@/components/fields';
import { ActionForm } from '@/components/form';
import { confirm } from '@/lib/actions';
import { accounts } from '@/lib/server';

export const metadata: Metadata = { title: 'Finish signing in', robots: 'noindex', referrer: 'no-referrer' };

/** A button, because mail scanners open links and would use up the token. */
export default async function Confirm({ searchParams }: { searchParams: Query }) {
  if (!accounts()) notFound();
  return (
    <>
      <h1>Finish signing in</h1>
      <ActionForm action={confirm} submit="Sign in">
        <input type="hidden" name="token" value={single((await searchParams)['token_hash']) ?? ''} />
      </ActionForm>
    </>
  );
}
