'use client';

import { useEffect, useState } from 'react';
import { EditableName } from '@/components/editable-name';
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
  retentionDays: number | null;
  apiKeys: ApiKey[];
}

const KEEP_FOR = [
  [7, '7 days'],
  [30, '30 days'],
  [90, '90 days'],
  [365, '1 year'],
  [null, 'Forever'],
] as const;

export default function KeysPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectName, setProjectName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [error, setError] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [typedName, setTypedName] = useState('');
  const [deleting, setDeleting] = useState(false);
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

  async function renameProject(id: string, name: string) {
    const res = await apiFetch(`/api/projects/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    setError(res.ok ? '' : 'Could not rename the project. Try again.');
    if (res.ok) await loadProjects();
    return res.ok;
  }

  async function setRetention(project: Project, value: string) {
    const days = value === '' ? null : Number(value);
    const shorter = days !== null && (project.retentionDays === null || days < project.retentionDays);
    if (
      shorter &&
      !window.confirm(
        `Delete traces in "${project.name}" that are older than ${days} days? This happens within an hour and cannot be undone.`
      )
    ) {
      return;
    }
    const res = await apiFetch(`/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ retentionDays: days }),
    });
    setError(res.ok ? '' : 'Could not change how long traces are kept. Try again.');
    await loadProjects();
  }

  async function deleteProject(e: React.FormEvent) {
    e.preventDefault();
    setDeleting(true);
    const res = await apiFetch(`/api/projects/${deletingId}`, { method: 'DELETE' });
    setDeleting(false);
    setError(res.ok ? '' : 'Could not delete the project. Its API keys may have stopped working. Try again.');
    if (res.ok) {
      setDeletingId('');
      setNewKey('');
    }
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
      <PageHeader title="Projects and API keys" description="Each project has its own traces and keys.">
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
            <EditableName name={p.name} onSave={(name) => renameProject(p.id, name)} />
            <span className="flex gap-4">
              <button onClick={() => createKey(p.id)} className="text-link">New key</button>
              <button
                onClick={() => {
                  setDeletingId(p.id);
                  setTypedName('');
                }}
                className="font-medium text-bad hover:underline"
              >
                Delete project
              </button>
            </span>
          </div>
          {deletingId === p.id && (
            <form onSubmit={deleteProject} className="space-y-3 border-b border-line bg-bad-soft p-4 text-sm">
              <p>
                This deletes the project with its API keys, traces, prompts, datasets and eval results.
                It cannot be undone.
              </p>
              <label className="block font-medium">
                Type <span className="break-all font-mono">{p.name}</span> to confirm
                <input
                  autoFocus
                  value={typedName}
                  onChange={(e) => setTypedName(e.target.value)}
                  className="field mt-1 block w-72 max-w-full font-normal"
                />
              </label>
              <div className="flex gap-2">
                <button disabled={deleting || typedName.trim() !== p.name} className="btn border-bad bg-surface text-bad">
                  {deleting ? 'Deleting...' : 'Delete project'}
                </button>
                <button type="button" onClick={() => setDeletingId('')} className="btn-secondary">Cancel</button>
              </div>
            </form>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-3 text-sm">
            <label htmlFor={`keep-${p.id}`} className="font-medium">Keep traces for</label>
            <select
              id={`keep-${p.id}`}
              value={p.retentionDays ?? ''}
              onChange={(e) => setRetention(p, e.target.value)}
              className="field py-1"
            >
              {KEEP_FOR.map(([days, label]) => (
                <option key={label} value={days ?? ''}>{label}</option>
              ))}
              {p.retentionDays !== null && !KEEP_FOR.some(([days]) => days === p.retentionDays) && (
                <option value={p.retentionDays}>{p.retentionDays} days</option>
              )}
            </select>
            <span className="text-xs text-muted">
              {p.retentionDays === null ? 'Traces are never deleted.' : 'Older traces are deleted every hour.'}
            </span>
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
