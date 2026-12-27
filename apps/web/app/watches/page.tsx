import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { as } from '@vkscope/db';
import { Choices, ContractFields, Field, single, type Query } from '@/components/fields';
import { ActionForm } from '@/components/form';
import { ContractLink } from '@/components/parts';
import { addWatch, deleteAccount, leave, removeWatch } from '@/lib/actions';
import { accounts, db } from '@/lib/server';
import { currentUser } from '@/lib/session';
import { date, short } from '@/lib/text';

export const metadata: Metadata = { title: 'Watch list' };

interface Row { id: string; network: string; contract_id: string; channel: string; url: string | null; secret: string | null; sent: number; failed: number; last: Date | null } // prettier-ignore

export default async function Watches({ searchParams }: { searchParams: Query }) {
  if (!accounts()) notFound();
  const user = await currentUser();
  if (!user) redirect('/sign-in');
  const p = await searchParams;
  // Runs with the user's own rights, so the database itself keeps other people's rows out.
  const { rows } = await as(db(), user.id, (q) =>
    q.query<Row>(
      `select w.id, w.network, w.contract_id, w.channel, w.url, w.secret, count(*) filter (where d.status = 'sent') sent,
          count(*) filter (where d.status = 'failed') failed, max(d.sent_at) last
        from vkscope.watches w left join vkscope.deliveries d on d.watch_id = w.id group by w.id order by w.created_at desc`,
    ),
  );
  return (
    <>
      <h1>Watch list</h1>
      <p>We tell you when the key, code, possible controllers or archive status of a contract changes. You can watch 25 contracts.</p>
      {rows.length > 0 && (
        <div className="scroll wide">
          <table className="cards">
            <thead><tr><th scope="col">Contract</th><th scope="col">Network</th><th scope="col">Sent to</th><th scope="col">Alerts</th><th scope="col">Remove</th></tr></thead>
            <tbody>
              {rows.map((w) => (
                <tr key={w.id}>
                  <th scope="row"><ContractLink network={w.network} id={w.contract_id} /></th>
                  <td>{w.network}</td>
                  <td>
                    {w.channel === 'email' ? 'Your email' : <span className="mono">{w.url}</span>}
                    {w.secret && <details><summary>Signing secret</summary><code>{w.secret}</code></details>}
                  </td>
                  <td>{w.sent === 0 ? 'None yet' : `${w.sent} sent, last on ${date(w.last!)}`}{w.failed > 0 && `. ${w.failed} failed`}</td>
                  <td><form action={removeWatch}><input type="hidden" name="id" value={w.id} /><button className="quiet" aria-label={`Remove ${short(w.contract_id)}`}>Remove</button></form></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2>Watch a contract</h2>
      <ActionForm action={addWatch} submit="Watch">
        <ContractFields network={single(p['network'])} contract={single(p['contract'])} />
        <Choices name="channel" legend="Tell me by" options={[['email', 'Email'], ['webhook', 'Webhook']]} value="email" />
        <Field name="url" label="Webhook URL" hint={<>Only for a webhook. Starts with https://. <Link href="/api-docs#webhooks">How to check the signature</Link></>} required={false} />
      </ActionForm>
      <h2>Account</h2>
      <p>Signed in as {user.email}.</p>
      <form action={leave}><button className="quiet">Sign out</button></form>
      <details>
        <summary>Delete my account</summary>
        <p>This deletes your email address, watch list and alert history at once. It cannot be undone.</p>
        <form action={deleteAccount}><button>Delete my account</button></form>
      </details>
    </>
  );
} // prettier-ignore
