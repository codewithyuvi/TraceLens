import Link from 'next/link';
import { Logo } from '@/components/logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { ForgotForm } from './forgot-form';

export const metadata = { title: 'Forgot your password? · TraceLens' };

export default function ForgotPasswordPage() {
    return (
        <div className="relative flex min-h-screen flex-col items-center gap-6 bg-soft px-5 py-16">
            <div className="absolute right-4 top-4">
                <ThemeToggle />
            </div>
            <Link href="/">
                <Logo />
            </Link>
            <ForgotForm />
        </div>
    );
}
