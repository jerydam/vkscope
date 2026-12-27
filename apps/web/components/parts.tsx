import Link from 'next/link';
import type { ReactNode } from 'react';
import type { CheckResult } from '@vkscope/core';
import { short } from '@/lib/text';

const STATUS: Record<CheckResult['status'], string> = {
  proven: 'Proven',
  claimed: 'Claimed',
  unknown: 'Unknown',
  'not-applicable': 'Does not apply',
};
export const Status = ({ value }: { value: CheckResult['status'] }) => (
  <span className={`status ${value}`}>{STATUS[value]}</span>
);

/** Our summaries mark code with backticks. Text from contracts never contains one. */
export const Marked = ({ children }: { children: string }) => (
  <>{children.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}</>
);

export const Check = ({ check: c, several }: { check: CheckResult; several: boolean }) => (
  <div className="check">
    <div>
      <Status value={c.status} />
    </div>
    <div>
      <h3>
        {c.title}{' '}
        <span className="soft mono">
          {c.id}
          {several && c.keyHash ? ` key ${c.keyHash.slice(0, 8)}` : ''}
        </span>
      </h3>
      <p>
        {c.finding === 'critical' && <span className="alarm">Serious problem. </span>}
        {c.finding === 'mismatch' && <span className="alarm">Does not match. </span>}
        {c.finding === 'notice' && <strong>Worth knowing. </strong>}
        <Marked>{c.summary}</Marked>
      </p>
      <details>
        <summary>How we know</summary>
        <p>
          <Marked>{c.basis}</Marked>
        </p>
        {c.evidence.length > 0 && (
          <dl className="facts small">
            {c.evidence.map((e, i) => (
              <div key={i} className="contents">
                <dt>{e.label}</dt>
                <dd className="mono">{e.value}</dd>
              </div>
            ))}
          </dl>
        )}
        <p className="small">Check it yourself:</p>
        <pre tabIndex={0}>
          <code>{c.reproduce}</code>
        </pre>
      </details>
    </div>
  </div>
);

export const ContractLink = ({ network, id, full }: { network: string; id: string; full?: boolean }) => (
  <Link className="mono" href={`/contract/${network}/${id}`} title={id} prefetch={false}>
    {full ? id : short(id)}
  </Link>
);

export const Search = ({ value = '' }: { value?: string }) => (
  <form action="/search" role="search">
    <label htmlFor="q">Contract ID, project or key hash</label>
    <div className="search">
      <input
        id="q"
        name="q"
        defaultValue={value}
        className="mono"
        autoComplete="off"
        spellCheck={false}
        maxLength={200}
        required
      />
      <button>Search</button>
    </div>
  </form>
);

export const Message = ({ problem, children }: { problem?: boolean; children: ReactNode }) => (
  <div className={problem ? 'message problem' : 'message'} role={problem ? 'alert' : 'status'}>
    {children}
  </div>
);
