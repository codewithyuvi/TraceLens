'use client';

import { useState } from 'react';

export default function LoginPage() {
    const [mode, setMode] = useState<'login' | 'signup'>('login');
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
                // Full load so the navigation bar picks up the new session
                window.location.assign('/');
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
        <div className="mx-auto max-w-sm rounded-lg border border-zinc-800 bg-zinc-900/50 p-6">
            <h1 className="text-xl font-semibold">
                {mode === 'login' ? 'Log in to TraceLens' : 'Create your account'}
            </h1>
            <form onSubmit={submit} className="mt-4 space-y-3">
                <label className="block text-sm text-zinc-300">
                    Email
                    <input
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5"
                    />
                </label>
                <label className="block text-sm text-zinc-300">
                    Password
                    <input
                        type="password"
                        required
                        minLength={mode === 'signup' ? 8 : undefined}
                        autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5"
                    />
                </label>
                {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
                <button
                    disabled={busy}
                    className="w-full rounded bg-sky-500 px-4 py-1.5 text-sm font-medium text-zinc-950 hover:bg-sky-400 disabled:opacity-50"
                >
                    {busy ? 'Please wait...' : mode === 'login' ? 'Log in' : 'Sign up'}
                </button>
            </form>
            <button
                type="button"
                onClick={() => {
                    setMode(mode === 'login' ? 'signup' : 'login');
                    setError('');
                }}
                className="mt-4 text-sm text-sky-400 hover:underline"
            >
                {mode === 'login' ? 'No account? Sign up' : 'Already have an account? Log in'}
            </button>
        </div>
    );
}
