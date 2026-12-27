'use client';

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <>
      <h1>We could not load this page</h1>
      <p>The problem is on our side and says nothing about any contract.</p>
      <button type="button" onClick={reset}>Try again</button>
    </>
  );
} // prettier-ignore
