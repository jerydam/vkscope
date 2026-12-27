'use server';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { parseManifest } from '@vkscope/core';
import { allow, as, enqueue, transaction } from '@vkscope/db';
import { checkUnsubscribe, checkWebhookUrl, newSecret } from '@vkscope/notify';
import { CONTRACT, NETWORK } from './api';
import { clientAddress, db, isLocal, secret } from './server';
import { confirmSignIn, currentUser, sendSignInLink, signOut } from './session';

export interface FormState {
  errors?: string[];
  done?: string;
}
const text = (f: FormData, name: string): string => {
  const v = f.get(name);
  return typeof v === 'string' ? v.trim() : '';
};
const limited = async (action: string, limit: number, seconds: number) =>
  !(await allow(db(), action, clientAddress(await headers()), limit, seconds, secret())).ok;
const known = async (network: string, id: string) =>
  NETWORK.test(network) && CONTRACT.test(id) &&
  (await db().query('select 1 from vkscope.contracts where network = $1 and id = $2', [network, id])).rowCount === 1; // prettier-ignore

/** Leaves out empty fields, so the schema's own messages name what is missing. */
function manifestFrom(f: FormData): unknown {
  const opt = (name: string) => text(f, name) || undefined;
  const file = (name: string) => (opt(`${name}Url`) || opt(`${name}Sha256`) ? { url: text(f, `${name}Url`), sha256: text(f, `${name}Sha256`).toLowerCase() } : undefined);
  const system = text(f, 'system');
  const groth16 = system === 'groth16';
  return {
    version: 1,
    contract: text(f, 'contract').toUpperCase(),
    network: text(f, 'network'),
    keyHash: opt('keyHash'),
    repository: text(f, 'repository').replace(/\.git$|\/$/, ''),
    commit: text(f, 'commit').toLowerCase(),
    system,
    curve: groth16 ? opt('curve') : undefined,
    circuit: text(f, 'circuit').replace(/^\.\//, ''),
    compiler: groth16
      ? { name: 'circom', version: '2.2.3', optimization: opt('optimization') }
      : system === 'ultrahonk' ? { name: 'nargo', version: '1.1.0', backend: '6.1.0' } : { name: 'risc0', version: text(f, 'risc0Version') },
    libraries: groth16 && f.get('circomlib') ? [{ name: 'circomlib', version: '2.0.5' }] : undefined,
    provingKey: groth16 ? file('provingKey') : undefined,
    ptau: groth16 ? file('ptau') : undefined,
    imageId: system === 'risc0' ? text(f, 'imageId').toLowerCase() : undefined,
  };
} // prettier-ignore

export async function submitCircuit(_: FormState, f: FormData): Promise<FormState> {
  let value: unknown;
  const json = text(f, 'json');
  try {
    value = json ? JSON.parse(json) : manifestFrom(f);
  } catch {
    return { errors: ['The manifest is not valid JSON.'] };
  }
  const parsed = parseManifest(value);
  if (!parsed.ok) return { errors: parsed.errors };
  const m = parsed.manifest;
  if (!(await known(m.network, m.contract))) return { errors: [`We do not know this contract on ${m.network}. It may be newer than the last census.`] };
  if (await limited('submit', 5, 3600)) return { errors: ['You can submit 5 circuits an hour. Try again later, or run the command line tool.'] };
  const id = await transaction(db(), async (q) => {
    const { rows } = await q.query<{ id: string }>('insert into vkscope.submissions (network, contract_id, manifest) values ($1, $2, $3) returning id', [m.network, m.contract, JSON.stringify(m)]);
    await enqueue(q, 'rebuild', { submissionId: rows[0]!.id }, { maxAttempts: 3 });
    return rows[0]!.id;
  });
  redirect(`/submission/${id}`);
} // prettier-ignore

export async function requestSignIn(_: FormState, f: FormData): Promise<FormState> {
  const email = text(f, 'email').toLowerCase();
  if (!/^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[^\s@<>"]{2,}$/.test(email)) return { errors: ['Enter an email address, such as name@example.org.'] };
  if (await limited('sign-in', 5, 900)) return { errors: ['Too many attempts. Wait 15 minutes and try again.'] };
  try {
    await sendSignInLink(email);
  } catch (e) {
    console.error(e);
    return { errors: ['We could not send the email. Try again in a few minutes.'] };
  }
  return { done: `We sent a sign-in link to ${email}. It works for a short time.` };
} // prettier-ignore

export async function confirm(_: FormState, f: FormData): Promise<FormState> {
  if (await limited('confirm', 20, 900)) return { errors: ['Too many attempts. Wait 15 minutes and try again.'] };
  if (!(await confirmSignIn(text(f, 'token'))))
    return { errors: ['This link has expired or was already used. Ask for a new one.'] };
  redirect('/watches');
}
export async function leave(): Promise<void> {
  await signOut();
  redirect('/');
}
export async function deleteAccount(): Promise<void> {
  const user = await currentUser();
  if (user) await db().query('delete from auth.users where id = $1', [user.id]);
  await signOut();
  redirect('/sign-in?deleted=1');
}

export async function addWatch(_: FormState, f: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect('/sign-in');
  const [network, contract, channel] = [text(f, 'network'), text(f, 'contract').toUpperCase(), text(f, 'channel') === 'webhook' ? 'webhook' : 'email'];
  if (!(await known(network, contract))) return { errors: [`We do not know this contract on ${network || 'that network'}.`] };
  let url: string | null = null;
  if (channel === 'webhook') {
    try {
      url = checkWebhookUrl(text(f, 'url'), { allowLocal: isLocal() && process.env['ALLOW_LOCAL_WEBHOOKS'] === '1' }).href;
    } catch (e) {
      return { errors: [e instanceof Error ? e.message : 'Enter a full URL.'] };
    }
  }
  try {
    await as(db(), user.id, (q) =>
      q.query('insert into vkscope.watches (user_id, network, contract_id, channel, url, secret) values ($1, $2, $3, $4, $5, $6)', [user.id, network, contract, channel, url, url && newSecret()]),
    );
  } catch (e) {
    const { code, message } = e as { code?: string; message?: string };
    if (code === '23505') return { errors: ['You already watch this contract that way.'] };
    if (code === 'P0001' && message === 'watch limit reached') return { errors: ['You can watch up to 25 contracts. Remove one first.'] };
    throw e;
  }
  revalidatePath('/watches');
  return { done: 'Added. We will tell you when something changes.' };
} // prettier-ignore

export async function removeWatch(f: FormData): Promise<void> {
  const user = await currentUser();
  const id = text(f, 'id');
  if (user && /^[0-9a-f-]{36}$/.test(id))
    await as(db(), user.id, (q) => q.query('delete from vkscope.watches where id = $1', [id]));
  revalidatePath('/watches');
}

export async function unsubscribe(_: FormState, f: FormData): Promise<FormState> {
  const [id, token] = [text(f, 'watch'), text(f, 'token')];
  if (!/^[0-9a-f-]{36}$/.test(id) || !checkUnsubscribe(id, token, secret())) return { errors: ['This link is not valid. Sign in to manage your watch list.'] };
  await db().query('delete from vkscope.watches where id = $1', [id]);
  return { done: 'Done. You will get no more emails about this contract.' };
} // prettier-ignore

export async function sendCorrection(_: FormState, f: FormData): Promise<FormState> {
  const [network, contract, message, contact] = [text(f, 'network'), text(f, 'contract').toUpperCase(), text(f, 'message'), text(f, 'contact')];
  const errors: string[] = [];
  if (!NETWORK.test(network) || !CONTRACT.test(contract)) errors.push('Contract ID: starts with C and has 56 characters.');
  if (message.length < 20 || message.length > 5000) errors.push('What is wrong: use 20 to 5,000 characters.');
  if (contact.length < 3 || contact.length > 320) errors.push('Contact: tell us how to reach you.');
  if (errors.length > 0) return { errors };
  if (await limited('correction', 5, 3600)) return { errors: ['You can send 5 reports an hour. Try again later.'] };
  await transaction(db(), async (q) => {
    const { rows } = await q.query<{ id: string }>('insert into vkscope_private.corrections (network, contract_id, message, contact) values ($1, $2, $3, $4) returning id', [network, contract, message, contact]);
    await enqueue(q, 'notify-correction', { id: rows[0]!.id }, { dedupe: `correction:${rows[0]!.id}` });
  });
  return { done: 'Thank you. We will look at it and answer you.' };
} // prettier-ignore
