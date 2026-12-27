import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { applyRebuild, type Manifest, type RebuildResult } from '@vkscope/core';
import { loadPublicReport } from '@vkscope/db';
import { Check, ContractLink, Message } from '@/components/parts';
import { Progress } from '@/components/progress';
import { SUBMISSION, type SubmissionRow } from '@/lib/queries';
import { db } from '@/lib/server';
import { date } from '@/lib/text';

export const metadata: Metadata = { title: 'Submitted circuit' };

export default async function Submission({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { rows } = await db().query<SubmissionRow & { manifest: Manifest; result: RebuildResult | null }>(
    `select ${SUBMISSION}, case when withheld then null else result end as result from vkscope.submissions where id = $1`,
    [id],
  );
  const s = rows[0];
  if (!s) notFound();
  const view = s.result ? await loadPublicReport(db(), s.network, s.contractId) : null;
  const checks =
    view && !('underReview' in view) && s.result
      ? applyRebuild(view.report, s.result).checks.filter((c) => c.id === 'VKS005' || (c.id === 'VKS004' && (s.result!.contributions || s.result!.transcriptProblem)))
      : [];
  return (
    <>
      <h1>Submitted circuit</h1>
      <dl className="facts">
        <dt>Contract</dt><dd><ContractLink network={s.network} id={s.contractId} full /> on {s.network}</dd>
        <dt>Source</dt><dd><a href={`${s.manifest.repository}/tree/${s.manifest.commit}`} rel="nofollow noreferrer">{s.manifest.repository.replace('https://github.com/', '')}</a> at <span className="mono">{s.manifest.commit}</span></dd>
        <dt>Circuit</dt><dd className="mono">{s.manifest.circuit}</dd>
        <dt>Submitted</dt><dd>{date(s.createdAt)}. We do not know by whom.</dd>
      </dl>
      {(s.status === 'queued' || s.status === 'running') && <Progress id={id} first={s.step ?? 'Waiting for a free worker'} />}
      {s.status === 'failed' && <Message problem><p>{s.step ?? 'Our worker had a problem.'}. <Link href={`/submit?network=${s.network}&contract=${s.contractId}`}>Submit it again</Link></p></Message>}
      {s.withheld && <Message><p>This result is under review. We will show it when the review is finished.</p></Message>}
      {checks.map((c, i) => <Check key={i} check={c} several={false} />)}
      {checks.length > 0 && <p><strong>A matching key does not mean the circuit is free of bugs. A missing match is not evidence of wrongdoing.</strong></p>}
      {s.result && s.result.steps.length > 0 && (
        <>
          <h2>Build log</h2>
          {s.result.steps.map((x, i) => (
            <details key={i} className="wide">
              <summary>{x.name}{x.code === 0 ? '' : ` (ended with ${x.code ?? 'a limit'})`}</summary>
              <pre className="log" tabIndex={0}><code>{`$ ${x.command}\n${x.log}`}</code></pre>
            </details>
          ))}
        </>
      )}
      <h2>Check it yourself</h2>
      <p>Save this as <code>vkscope.json</code> and run the command.</p>
      <pre tabIndex={0}><code>{JSON.stringify(s.manifest, null, 2)}</code></pre>
      <pre tabIndex={0}><code>{`vkscope verify ${s.contractId} --manifest vkscope.json`}</code></pre>
    </>
  );
} // prettier-ignore
