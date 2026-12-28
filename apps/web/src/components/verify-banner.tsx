'use client';

import { useState } from 'react';

// Shown until the user opens the link in the email check
export function VerifyBanner({ email }: { email: string }) {
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);

    async function resend() {
        setBusy(true);
        const res = await fetch('/api/auth/verify-email', { method: 'POST' }).catch(() => null);
        const data = await res?.json().catch(() => ({}));
        if (data?.verified) window.location.reload();
        setNote(res?.ok ? `Sent. Check ${email}.` : data?.error || 'Could not send it. Try again.');
        setBusy(false);
    }

    return (
        <div role="status" className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-line bg-soft px-4 py-3 text-sm">
            <span>
                Confirm your email: we sent a link to <strong>{email}</strong>. You need it to reset your password.
            </span>
            <button type="button" onClick={resend} disabled={busy} className="text-link">
                {busy ? 'Sending...' : 'Send again'}
            </button>
            {note && <span className="text-muted">{note}</span>}
        </div>
    );
}
