'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';

interface Invite {
  id: string;
  email: string;
  expiresAt: string;
}

// Sends people a link to create an account, which works even while sign-up is closed
export function InvitePeople() {
  const [invites, setInvites] = useState<Invite[] | null>(null);
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function load() {
    const res = await apiFetch('/api/invites');
    if (res.ok) setInvites(((await res.json()) as { invites: Invite[] }).invites);
  }

  useEffect(() => {
    load();
  }, []);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setError('');
    setNotice('');
    const res = await apiFetch('/api/invites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    if (res.ok) {
      setNotice(`Invite sent to ${email.trim()}.`);
      setEmail('');
      await load();
    } else {
      const data = await res.json().catch(() => null);
      setError(data?.error ?? 'Could not send the invite. Try again.');
    }
    setSending(false);
  }

  async function cancel(invite: Invite) {
    if (!window.confirm(`Cancel the invite to ${invite.email}? Its link will stop working.`)) return;
    const res = await apiFetch(`/api/invites/${invite.id}`, { method: 'DELETE' });
    setError(res.ok ? '' : 'Could not cancel the invite. Try again.');
    setNotice('');
    await load();
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Invite people</h2>
      </div>
      <form onSubmit={send} className="space-y-3 p-4">
        <p className="text-sm text-muted">
          Email someone a link to create their own account. It works for 7 days, and only for that email address.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            type="email"
            required
            aria-label="Email address to invite"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            className="field min-w-0 max-w-md flex-1 basis-56"
          />
          <button disabled={sending} className="btn-primary">{sending ? 'Sending...' : 'Send invite'}</button>
        </div>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        {notice && <p role="status" className="text-sm">{notice}</p>}
      </form>
      {invites && invites.length > 0 && (
        <ul className="divide-y divide-line border-t border-line">
          {invites.map((invite) => (
            <li key={invite.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
              <span>{invite.email}</span>
              <span className="text-xs text-muted">Not used yet, works until {new Date(invite.expiresAt).toLocaleDateString()}</span>
              <button onClick={() => cancel(invite)} className="ml-auto font-medium text-bad hover:underline">
                Cancel
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
