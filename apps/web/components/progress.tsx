'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

/** Asks every two seconds and reloads the page's data when the build ends. */
export function Progress({ id, first }: { id: string; first: string }) {
  const router = useRouter();
  const [text, setText] = useState(first);
  useEffect(() => {
    const timer = setInterval(async () => {
      try {
        const r = await fetch(`/api/submissions/${id}`);
        if (!r.ok) return;
        const s = (await r.json()) as { status: string; step: string | null };
        if (s.status === 'done' || s.status === 'failed') {
          clearInterval(timer);
          router.refresh();
        } else setText(s.step ?? (s.status === 'queued' ? 'Waiting for a free worker' : 'Working'));
      } catch {
        // The network dropped. The next turn tries again.
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [id, router]);
  return <p role="status">{text}…</p>;
}
