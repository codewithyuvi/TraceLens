import Link from 'next/link';
import { prisma } from '@llm-obs/db';
import { Logo } from '@/components/logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { TOKEN_ERRORS, redeemToken } from '@/lib/email-tokens';

export const metadata = { title: 'Confirm your email · TraceLens' };

// Opening the emailed link confirms the address
export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
    const { token } = await searchParams;
    const result = await redeemToken(token ?? '', 'verify_email');
    if (result.ok) {
        await prisma.user.update({ where: { id: result.userId }, data: { emailVerifiedAt: new Date() } });
    }

    return (
        <div className="relative flex min-h-screen flex-col items-center gap-6 bg-soft px-5 py-16">
            <div className="absolute right-4 top-4">
                <ThemeToggle />
            </div>
            <Link href="/">
                <Logo />
            </Link>
            <div className="panel w-full max-w-sm p-6">
                <h1 className="font-display text-xl font-bold">{result.ok ? 'Email confirmed' : 'Could not confirm your email'}</h1>
                <p role={result.ok ? 'status' : 'alert'} className={`mt-3 text-sm ${result.ok ? '' : 'text-bad'}`}>
                    {result.ok
                        ? 'Thanks. You can now reset your password by email if you ever forget it.'
                        : `${TOKEN_ERRORS[result.error]} Log in, and use "Send again" at the top of the page.`}
                </p>
                <Link href="/traces" className="btn-primary mt-4 inline-block">
                    Go to TraceLens
                </Link>
            </div>
        </div>
    );
}
