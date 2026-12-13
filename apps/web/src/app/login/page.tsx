import Link from 'next/link';
import { Logo } from '@/components/logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { LoginForm } from './login-form';

export default async function LoginPage({
    searchParams,
}: {
    searchParams: Promise<{ mode?: string }>;
}) {
    const signupOpen = process.env.ALLOW_SIGNUP !== 'false';
    const { mode } = await searchParams;

    return (
        <div className="relative flex min-h-screen flex-col items-center gap-6 bg-soft px-5 py-16">
            <div className="absolute right-4 top-4">
                <ThemeToggle />
            </div>
            <Link href="/">
                <Logo />
            </Link>
            <LoginForm initialMode={signupOpen && mode === 'signup' ? 'signup' : 'login'} signupOpen={signupOpen} />
        </div>
    );
}
