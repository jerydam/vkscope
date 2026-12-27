import type { Metadata } from 'next';
import { single, type Query } from '@/components/fields';
import { ActionForm } from '@/components/form';
import { unsubscribe } from '@/lib/actions';

export const metadata: Metadata = { title: 'Stop emails', robots: 'noindex', referrer: 'no-referrer' };

export default async function Unsubscribe({ searchParams }: { searchParams: Query }) {
  const p = await searchParams;
  return (
    <>
      <h1>Stop emails about this contract</h1>
      <ActionForm action={unsubscribe} submit="Stop emails" hideWhenDone>
        <input type="hidden" name="watch" value={single(p['watch']) ?? ''} />
        <input type="hidden" name="token" value={single(p['token']) ?? ''} />
      </ActionForm>
    </>
  );
}
