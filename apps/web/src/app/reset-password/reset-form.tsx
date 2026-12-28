'use client';

import Link from 'next/link';
import { useState } from 'react';

export function ResetForm({ token }: { token: string }) {
    const [password, setPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [error, setError] = useState('');
    const [linkBroken, setLinkBroken] = useState(!token);
    const [busy, setBusy] = useState(false);

    async function submit(e: React.FormEvent) {
        e.preventDefault();
        if (password !== confirm) {
            setError('The two passwords are different.');
            return;
        }
        setBusy(true);
        setError('');
        try {
            const res = await fetch('/api/auth/reset-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token, password }),
            });
            if (res.ok) {
                // Full load so the app picks up the new session
                window.location.assign('/traces');
                return;
            }
            const data = await res.json().catch(() => ({}));
            setError(data.error || 'Something went wrong. Try again.');
            if (data.reason) setLinkBroken(true);
        } catch {
            setError('Could not reach the server.');
        }
        setBusy(false);
    }

    return (
        <div className="panel w-full max-w-sm p-6">
            <h1 className="font-display text-xl font-bold">Choose a new password</h1>
            {linkBroken ? (
                <div className="mt-4 space-y-3 text-sm">
                    <p role="alert" className="text-bad">{error || 'This link is not complete. Open the link from the email again.'}</p>
                    <Link href="/forgot-password" className="btn-primary inline-block">
                        Ask for a new link
                    </Link>
                </div>
            ) : (
                <form onSubmit={submit} className="mt-4 space-y-3">
                    <label className="block text-sm font-medium">
                        New password
                        <input
                            type="password"
                            required
                            minLength={8}
                            autoComplete="new-password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="field mt-1 w-full"
                        />
                    </label>
                    <label className="block text-sm font-medium">
                        The same password again
                        <input
                            type="password"
                            required
                            minLength={8}
                            autoComplete="new-password"
                            value={confirm}
                            onChange={(e) => setConfirm(e.target.value)}
                            className="field mt-1 w-full"
                        />
                    </label>
                    <p className="text-xs text-muted">At least 8 characters. You&apos;ll be logged out everywhere else.</p>
                    {error && <p role="alert" className="text-sm text-bad">{error}</p>}
                    <button disabled={busy} className="btn-primary w-full">
                        {busy ? 'Please wait...' : 'Save the new password'}
                    </button>
                </form>
            )}
        </div>
    );
}
