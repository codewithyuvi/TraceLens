'use client';

import Link from 'next/link';
import { useState } from 'react';

export function LoginForm({
    initialMode,
    signupOpen,
}: {
    initialMode: 'login' | 'signup';
    signupOpen: boolean;
}) {
    const [mode, setMode] = useState(initialMode);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    async function submit(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            const res = await fetch(`/api/auth/${mode}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password }),
            });
            if (res.ok) {
                // Full load so the app picks up the new session
                window.location.assign('/traces');
                return;
            }
            const data = await res.json().catch(() => ({}));
            setError(data.error || 'Something went wrong. Try again.');
        } catch {
            setError('Could not reach the server.');
        }
        setBusy(false);
    }

    return (
        <div className="panel w-full max-w-sm p-6">
            <h1 className="font-display text-xl font-bold">
                {mode === 'login' ? 'Log in' : 'Create your account'}
            </h1>
            <form onSubmit={submit} className="mt-4 space-y-3">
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
                <label className="block text-sm font-medium">
                    Password
                    <input
                        type="password"
                        required
                        minLength={mode === 'signup' ? 8 : undefined}
                        autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="field mt-1 w-full"
                    />
                </label>
                {mode === 'signup' && <p className="text-xs text-muted">At least 8 characters.</p>}
                {mode === 'login' && (
                    <Link href="/forgot-password" className="text-link block text-sm">
                        Forgot your password?
                    </Link>
                )}
                {error && <p role="alert" className="text-sm text-bad">{error}</p>}
                <button disabled={busy} className="btn-primary w-full">
                    {busy ? 'Please wait...' : mode === 'login' ? 'Log in' : 'Create account'}
                </button>
            </form>
            {signupOpen && (
                <button
                    type="button"
                    onClick={() => {
                        setMode(mode === 'login' ? 'signup' : 'login');
                        setError('');
                    }}
                    className="text-link mt-4 text-sm"
                >
                    {mode === 'login' ? 'No account? Create one' : 'Already have an account? Log in'}
                </button>
            )}
        </div>
    );
}
