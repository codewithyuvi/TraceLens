'use client';

import Link from 'next/link';
import { useState } from 'react';

export function LoginForm({
    initialMode,
    signup,
    domains,
    invite,
    inviteError,
}: {
    initialMode: 'login' | 'signup';
    // open: anyone; domains: people at these email domains, after an email link; closed: invite only
    signup: 'open' | 'domains' | 'closed';
    domains: string[];
    invite?: { token: string; email: string };
    inviteError?: string;
}) {
    const [mode, setMode] = useState(initialMode);
    const [email, setEmail] = useState(invite?.email ?? '');
    const [password, setPassword] = useState('');
    const [error, setError] = useState(inviteError ?? '');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);

    const signingUp = mode === 'signup';
    // Without an invite, people at an allowed domain first get a link by email, then choose a password
    const emailFirst = signingUp && !invite && signup === 'domains';
    const canSwitch = Boolean(invite) || signup !== 'closed';

    async function submit(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError('');
        setNotice('');
        try {
            const res = await fetch(`/api/auth/${mode}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(signingUp && invite ? { email, password, invite: invite.token } : { email, password }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.status === 202) {
                setNotice(data.message);
            } else if (res.ok) {
                // Full load so the app picks up the new session
                window.location.assign('/traces');
                return;
            } else {
                setError(data.error || 'Something went wrong. Try again.');
            }
        } catch {
            setError('Could not reach the server.');
        }
        setBusy(false);
    }

    return (
        <div className="panel w-full max-w-sm p-6">
            <h1 className="font-display text-xl font-bold">{signingUp ? 'Create your account' : 'Log in'}</h1>
            {signingUp && invite && <p className="mt-1 text-sm text-muted">You were invited to TraceLens.</p>}
            {emailFirst && (
                <p className="mt-1 text-sm text-muted">
                    Open to email addresses at {domains.join(', ')}. We&apos;ll email you a link to finish.
                </p>
            )}
            <form onSubmit={submit} className="mt-4 space-y-3">
                <label className="block text-sm font-medium">
                    Email
                    <input
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        readOnly={signingUp && Boolean(invite)}
                        onChange={(e) => setEmail(e.target.value)}
                        className="field mt-1 w-full read-only:bg-soft read-only:text-muted"
                    />
                </label>
                {!emailFirst && (
                    <label className="block text-sm font-medium">
                        Password
                        <input
                            type="password"
                            required
                            minLength={signingUp ? 8 : undefined}
                            autoComplete={signingUp ? 'new-password' : 'current-password'}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="field mt-1 w-full"
                        />
                    </label>
                )}
                {signingUp && !emailFirst && <p className="text-xs text-muted">At least 8 characters.</p>}
                {!signingUp && (
                    <Link href="/forgot-password" className="text-link block text-sm">
                        Forgot your password?
                    </Link>
                )}
                {error && <p role="alert" className="text-sm text-bad">{error}</p>}
                {notice && <p role="status" className="text-sm">{notice}</p>}
                <button disabled={busy} className="btn-primary w-full">
                    {busy ? 'Please wait...' : !signingUp ? 'Log in' : emailFirst ? 'Email me a link' : 'Create account'}
                </button>
            </form>
            {canSwitch ? (
                <button
                    type="button"
                    onClick={() => {
                        setMode(signingUp ? 'login' : 'signup');
                        setError('');
                        setNotice('');
                    }}
                    className="text-link mt-4 text-sm"
                >
                    {signingUp ? 'Already have an account? Log in' : 'No account? Create one'}
                </button>
            ) : (
                <p className="mt-4 text-sm text-muted">New here? Ask someone with an account to invite you.</p>
            )}
        </div>
    );
}
