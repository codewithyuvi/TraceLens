import Link from 'next/link';
import { Logo } from '@/components/logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { ResetForm } from './reset-form';

export const metadata = { title: 'Choose a new password · TraceLens' };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
    const { token } = await searchParams;
    return (
        <div className="relative flex min-h-screen flex-col items-center gap-6 bg-soft px-5 py-16">
            <div className="absolute right-4 top-4">
                <ThemeToggle />
            </div>
            <Link href="/">
                <Logo />
            </Link>
            <ResetForm token={token ?? ''} />
        </div>
    );
}
