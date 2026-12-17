'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Logo } from './logo';
import { ThemeToggle } from './theme-toggle';

const LINKS = [
    { href: '/overview', label: 'Overview' },
    { href: '/traces', label: 'Traces' },
    { href: '/evals', label: 'Evals' },
    { href: '/prompts', label: 'Prompts' },
    { href: '/keys', label: 'API keys' },
    { href: '/settings', label: 'Settings' },
];

export function Sidebar({ email }: { email: string }) {
    const pathname = usePathname();

    async function logout() {
        await fetch('/api/auth/logout', { method: 'POST' });
        window.location.assign('/login');
    }

    return (
        <aside className="flex flex-col gap-4 border-b border-line bg-soft p-4 md:sticky md:top-0 md:h-screen md:border-b-0 md:border-r">
            <Link href="/traces" className="px-2 py-1">
                <Logo />
            </Link>

            <nav className="flex flex-wrap gap-1 md:flex-col">
                {LINKS.map((link) => {
                    const active = pathname === link.href || pathname.startsWith(`${link.href}/`);
                    return (
                        <Link
                            key={link.href}
                            href={link.href}
                            aria-current={active ? 'page' : undefined}
                            className={`rounded-md px-3 py-2 text-sm ${active
                                ? 'bg-brand-soft font-semibold text-brand'
                                : 'text-muted hover:bg-surface hover:text-ink'
                                }`}
                        >
                            {link.label}
                        </Link>
                    );
                })}
            </nav>

            <div className="flex items-center justify-between gap-3 px-2 text-sm md:mt-auto md:flex-col md:items-start md:gap-1">
                <span className="max-w-full truncate text-muted" title={email}>{email}</span>
                <div className="flex items-center gap-3">
                    <button onClick={logout} className="text-link">Log out</button>
                    <ThemeToggle />
                </div>
            </div>
        </aside>
    );
}
