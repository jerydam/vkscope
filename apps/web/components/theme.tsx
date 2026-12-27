'use client';
import { useEffect, useState } from 'react';

/** Follows the system until the reader chooses. The choice stays in this browser. */
export function Theme() {
  const [dark, setDark] = useState<boolean | null>(null);
  useEffect(() => {
    const saved = localStorage.getItem('theme');
    setDark(saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches);
  }, []);
  if (dark === null) return null;
  return (
    <button
      type="button"
      className="quiet"
      onClick={() => {
        const next = dark ? 'light' : 'dark';
        document.documentElement.dataset['theme'] = next;
        localStorage.setItem('theme', next);
        setDark(!dark);
      }}
    >
      {dark ? 'Light theme' : 'Dark theme'}
    </button>
  );
}
