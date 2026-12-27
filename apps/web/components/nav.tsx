'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const LINKS = [['/explorer', 'Explorer'], ['/submit', 'Submit a circuit'], ['/learn', 'Learn'], ['/stats', 'Statistics'], ['/watches', 'Watch list']] as const; // prettier-ignore

export function Nav({ accounts }: { accounts: boolean }) {
  const path = usePathname();
  return (
    <nav aria-label="Main">
      {LINKS.filter(([href]) => accounts || href !== '/watches').map(([href, text]) => (
        <Link key={href} href={href} prefetch={false} aria-current={path === href ? 'page' : undefined}>
          {text}
        </Link>
      ))}
    </nav>
  );
}
