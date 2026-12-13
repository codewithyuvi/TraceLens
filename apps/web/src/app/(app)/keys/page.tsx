'use client';

import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/page-header';
import { apiFetch } from '@/lib/api-fetch';

interface ApiKey {
  id: string;
  preview: string;
  lastUsed: string | null;
}
interface Project {
  id: string;
  name: string;
  apiKeys: ApiKey[];
}

export default function KeysPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectName, setProjectName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  async function loadProjects() {
    const data = await apiFetch('/api/projects').then((r) => r.json());
    setProjects(data.projects || []);
    setLoading(false);
  }

  useEffect(() => {
    loadProjects();
  }, []);

  async function createProject(e: React.FormEvent) {
    e.preventDefault();
    if (!projectName.trim()) return;
    const res = await apiFetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: projectName }),
    });
    if (!res.ok) return setError('Could not create the project. Try again.');
    setError('');
    setNewKey((await res.json()).key);
    setProjectName('');
    await loadProjects();
  }

  async function createKey(projectId: string) {
    const res = await apiFetch(`/api/projects/${projectId}/keys`, { method: 'POST' });
    if (!res.ok) return setError('Could not create the key. Try again.');
    setError('');
    setNewKey((await res.json()).key);
    await loadProjects();
  }

  async function revokeKey(key: ApiKey) {
    if (!window.confirm(`Revoke ${key.preview}? Apps using it will stop sending traces.`)) return;
    const res = await apiFetch(`/api/keys/${key.id}`, { method: 'DELETE' });
    if (!res.ok) return setError('Could not revoke the key. Try again.');
    setError('');
    setNewKey('');
    await loadProjects();
  }

  return (
    <div className="space-y-6">
      <PageHeader title="API keys" description="Each project has its own traces and keys.">
        <form onSubmit={createProject} className="flex gap-2">
          <input
            aria-label="New project name"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder="New project name"
            className="field"
          />
          <button className="btn-primary">Create project</button>
        </form>
      </PageHeader>

      {error && <p role="alert" className="text-sm text-bad">{error}</p>}

      {newKey && (
        <div className="rounded-lg border border-gold bg-gold-soft p-4 text-sm">
          <p className="font-semibold">Copy this key now. It will not be shown again.</p>
          <p className="mt-2 break-all rounded-md bg-surface p-3 font-mono text-xs">{newKey}</p>
          <div className="mt-3 flex gap-2">
            <button onClick={() => navigator.clipboard.writeText(newKey)} className="btn-primary">Copy</button>
            <button onClick={() => setNewKey('')} className="btn-secondary">Done</button>
          </div>
        </div>
      )}

      {!loading && projects.length === 0 && (
        <div className="panel px-6 py-10 text-sm text-muted">
          No projects yet. Create one to get your first API key.
        </div>
      )}

      {projects.map((p) => (
        <section key={p.id} className="panel">
          <div className="panel-head">
            <h2>{p.name}</h2>
            <button onClick={() => createKey(p.id)} className="text-link">New key</button>
          </div>
          {p.apiKeys.length === 0 && (
            <p className="px-4 py-3 text-sm text-muted">This project has no active key.</p>
          )}
          <ul className="divide-y divide-line">
            {p.apiKeys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
                <span className="font-mono text-xs">{k.preview}</span>
                <span className="text-xs text-muted">
                  {k.lastUsed ? `Last used ${new Date(k.lastUsed).toLocaleString()}` : 'Never used'}
                </span>
                <button onClick={() => revokeKey(k)} className="ml-auto font-medium text-bad hover:underline">
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
