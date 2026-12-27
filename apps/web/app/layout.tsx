import './globals.css';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { TOOL_NAME } from '@vkscope/core';
import { Nav } from '@/components/nav';
import { Theme } from '@/components/theme';
import { accounts, repoUrl, siteUrl } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const generateMetadata = (): Metadata => ({
  metadataBase: new URL(siteUrl()),
  title: { default: `${TOOL_NAME}: ZK verifiers on Stellar`, template: `%s · ${TOOL_NAME}` },
  description:
    'Every contract on Stellar that verifies zero-knowledge proofs, and what can be proven about its verifying key.',
});

export default async function Layout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const repo = repoUrl();
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: `try{const t=localStorage.getItem('theme');if(t==='dark'||t==='light')document.documentElement.dataset.theme=t}catch{}` }} />
      </head>
      <body>
        <a className="skip" href="#main">Skip to content</a>
        <header className="top">
          <div className="wrap">
            <Link href="/" className="name">{TOOL_NAME}</Link>
            <Nav accounts={accounts()} />
            <Theme />
          </div>
        </header>
        <main id="main" className="wrap">{children}</main>
        <footer className="foot">
          <div className="wrap">
            <ul>
              <li><Link href="/methodology" prefetch={false}>Methodology</Link></li>
              <li><Link href="/limits" prefetch={false}>Limits</Link></li>
              <li><Link href="/api-docs" prefetch={false}>API and data</Link></li>
              <li><Link href="/corrections" prefetch={false}>Corrections</Link></li>
              <li><Link href="/privacy" prefetch={false}>Privacy</Link></li>
              {repo && <li><a href={repo}>Source code</a></li>}
            </ul>
            <p>An independent open source project. Not affiliated with or endorsed by the Stellar Development Foundation.</p>
          </div>
        </footer>
      </body>
    </html>
  );
} // prettier-ignore
