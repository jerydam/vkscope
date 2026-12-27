'use client';
import { startTransition, useActionState, useEffect, useRef, type ReactNode } from 'react';
import type { FormState } from '@/lib/actions';

/** A form that shows what went wrong above the fields, moves focus there, and keeps what was typed. */
export function ActionForm({ action, submit, children, hideWhenDone = false }: { action: (s: FormState, f: FormData) => Promise<FormState>; submit: string; children: ReactNode; hideWhenDone?: boolean }) {
  const [state, run, pending] = useActionState(action, {});
  const message = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.errors || state.done) message.current?.focus();
  }, [state]);
  return (
    <form
      onSubmit={(e) => {
        // Sending by hand keeps the fields filled after an error. Without JavaScript the form still works.
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => run(data));
      }}
      action={run}
    >
      {(state.errors || state.done) && (
        <div ref={message} tabIndex={-1} role={state.errors ? 'alert' : 'status'} className={state.errors ? 'message problem' : 'message'}>
          {state.done ? <p>{state.done}</p> : (
            <>
              <p>Please fix this:</p>
              <ul>{state.errors!.map((x) => <li key={x}>{x}</li>)}</ul>
            </>
          )}
        </div>
      )}
      {!(state.done && hideWhenDone) && (
        <>
          {children}
          <button disabled={pending}>{pending ? 'Working…' : submit}</button>
        </>
      )}
    </form>
  );
} // prettier-ignore
