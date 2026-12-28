'use client';

import Link from 'next/link';
import { useState } from 'react';

export function ForgotForm() {
    const [email, setEmail] = useState('');
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    async function submit(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            const res = await fetch('/api/auth/forgot-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) setMessage(data.message);
            else setError(data.error || 'Something went wrong. Try again.');
        } catch {
            setError('Could not reach the server.');
        }
        setBusy(false);
    }

    return (
        <div className="panel w-full max-w-sm p-6">
            <h1 className="font-display text-xl font-bold">Forgot your password?</h1>
            {message ? (
                <p role="status" className="mt-4 text-sm">
                    {message}
                </p>
            ) : (
                <form onSubmit={submit} className="mt-4 space-y-3">
                    <p className="text-sm text-muted">Enter your account&apos;s email, and we&apos;ll send you a link to choose a new password.</p>
                    <label className="block text-sm font-medium">
                        Email
                        <input
                            type="email"
                            required
                            autoComplete="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            className="field mt-1 w-full"
                        />
                    </label>
                    {error && <p role="alert" className="text-sm text-bad">{error}</p>}
                    <button disabled={busy} className="btn-primary w-full">
                        {busy ? 'Please wait...' : 'Send the link'}
                    </button>
                </form>
            )}
            <Link href="/login" className="text-link mt-4 inline-block text-sm">
                Back to log in
            </Link>
        </div>
    );
}
