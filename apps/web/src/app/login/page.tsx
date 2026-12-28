import Link from 'next/link';
import { Logo } from '@/components/logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { findInvite, signupMode, signupPolicy } from '@/lib/invites';
import { LoginForm } from './login-form';

export default async function LoginPage({
    searchParams,
}: {
    searchParams: Promise<{ mode?: string; invite?: string }>;
}) {
    const policy = signupPolicy();
    const signup = signupMode(policy);
    const { mode, invite } = await searchParams;

    // An invite link: sign up with the email it was sent to
    let invited: { token: string; email: string } | undefined;
    let inviteError: string | undefined;
    if (invite) {
        const found = await findInvite(invite);
        if (found.ok) invited = { token: invite, email: found.invite.email };
        else inviteError = found.error;
    }

    return (
        <div className="relative flex min-h-screen flex-col items-center gap-6 bg-soft px-5 py-16">
            <div className="absolute right-4 top-4">
                <ThemeToggle />
            </div>
            <Link href="/">
                <Logo />
            </Link>
            <LoginForm
                initialMode={invited || (signup !== 'closed' && mode === 'signup') ? 'signup' : 'login'}
                signup={signup}
                domains={policy.domains}
                invite={invited}
                inviteError={inviteError}
            />
        </div>
    );
}
