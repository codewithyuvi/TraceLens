'use client';

import { useEffect, useState } from 'react';
import { InvitePeople } from '@/components/invite-people';
import { PageHeader } from '@/components/page-header';
import { apiFetch } from '@/lib/api-fetch';
import { PROVIDER_IDS, PROVIDERS, type ProviderId } from '@/lib/providers';

export default function SettingsPage() {
  // The last four characters of each saved key
  const [saved, setSaved] = useState<Partial<Record<ProviderId, string>> | null>(null);
  const [failed, setFailed] = useState(false);

  async function loadKeys() {
    const res = await apiFetch('/api/provider-keys');
    if (!res.ok) return setFailed(true);
    const { keys } = (await res.json()) as { keys: { provider: ProviderId; lastFour: string }[] };
    setSaved(Object.fromEntries(keys.map((k) => [k.provider, k.lastFour])));
  }

  useEffect(() => {
    loadKeys();
  }, []);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Evals use your own AI key to answer and score your questions. One key is enough."
      />
      {failed && <p role="alert" className="text-sm text-bad">Could not load your keys. Reload the page.</p>}
      {saved && PROVIDER_IDS.map((id) => <ProviderKey key={id} id={id} lastFour={saved[id]} onChanged={loadKeys} />)}
      <p className="max-w-prose text-xs text-muted">
        Keys are encrypted before they are saved, and are used only for your evals.
      </p>
      <InvitePeople />
    </div>
  );
}

function ProviderKey({ id, lastFour, onChanged }: { id: ProviderId; lastFour?: string; onChanged: () => Promise<void> }) {
  const { name, note, getKeyUrl } = PROVIDERS[id];
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const res = await apiFetch('/api/provider-keys', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: id, key }),
    });
    if (res.ok) {
      setKey('');
      await onChanged();
    } else {
      const data = await res.json().catch(() => null);
      setError(data?.error ?? 'Could not save the key. Try again.');
    }
    setSaving(false);
  }

  async function remove() {
    if (!window.confirm(`Remove your ${name} key? Evals with ${name} models will stop working.`)) return;
    const res = await apiFetch(`/api/provider-keys?provider=${id}`, { method: 'DELETE' });
    setError(res.ok ? '' : 'Could not remove the key. Try again.');
    await onChanged();
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{name}</h2>
        {lastFour ? (
          <span className="flex items-center gap-4">
            <span className="text-xs font-normal text-muted">Saved, ends in <span className="font-mono">{lastFour}</span></span>
            <button onClick={remove} className="font-medium text-bad hover:underline">Remove</button>
          </span>
        ) : (
          <span className="text-xs font-normal text-muted">No key</span>
        )}
      </div>
      <form onSubmit={save} className="space-y-3 p-4">
        <p className="text-sm text-muted">
          {note} <a href={getKeyUrl} target="_blank" rel="noreferrer" className="text-link">Get a key</a>
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            type="password"
            autoComplete="off"
            required
            aria-label={`${name} API key`}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={lastFour ? 'Paste a new key to replace it' : 'Paste your key'}
            className="field min-w-0 max-w-md flex-1 basis-56"
          />
          <button disabled={saving} className="btn-primary">{saving ? 'Checking...' : 'Save key'}</button>
        </div>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      </form>
    </section>
  );
}
