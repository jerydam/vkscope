import type { Metadata } from 'next';
import { accounts } from '@/lib/server';

export const metadata: Metadata = { title: 'Privacy' };

export default function Privacy() {
  return (
    <>
      <h1>Privacy</h1>
      <p>You can read everything here without an account. We use no analytics, advertising or tracking.</p>
      <h2>What we store</h2>
      <ul>
        {accounts() && <li><strong>If you sign in:</strong> your email address, watch list, webhook addresses and a record of alerts sent. One cookie keeps you signed in for 14 days.</li>}
        <li><strong>If you submit a circuit:</strong> the manifest, which is public. We do not store who sent it.</li>
        <li><strong>If you report a mistake:</strong> your message and contact details, which only we can read.</li>
        <li><strong>To limit abuse:</strong> a scrambled form of your network address, deleted within 3 days.</li>
      </ul>
      <p>Your choice of light or dark theme stays in your browser.</p>
      <h2>Who else handles it</h2>
      <p>Our hosting company, database (Supabase){accounts() && ' and email service (Resend)'} process data for us. They may keep their own short-term logs.</p>
      <h2>Deleting your data</h2>
      <p>{accounts() && 'You can delete your account on the watch list page. Your address, watch list and alert history go at once. '}To remove a mistake report, write to us through the corrections page.</p>
    </>
  );
} // prettier-ignore
