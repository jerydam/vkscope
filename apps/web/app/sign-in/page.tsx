import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Field, type Query } from '@/components/fields';
import { ActionForm } from '@/components/form';
import { Message } from '@/components/parts';
import { requestSignIn } from '@/lib/actions';
import { accounts } from '@/lib/server';

export const metadata: Metadata = { title: 'Sign in' };

export default async function SignIn({ searchParams }: { searchParams: Query }) {
  if (!accounts()) notFound();
  return (
    <>
      <h1>Sign in</h1>
      {(await searchParams)['deleted'] && <Message><p>Your account and watch list were deleted.</p></Message>}
      <p>You only need an account to watch contracts. We email you a link, so there is no password.</p>
      <ActionForm action={requestSignIn} submit="Email me a link" hideWhenDone>
        <Field name="email" label="Email" type="email" max={254} />
      </ActionForm>
    </>
  );
} // prettier-ignore
