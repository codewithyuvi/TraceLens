'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';

interface ApiKey {
  id: string;
  name: string;
  preview: string;
  lastUsed: string | null;
}
interface Project {
  id: string;
  name: string;
  apiKeys: ApiKey[];
}
interface PromptVersion {
  id: string;
  name: string;
  version: number;
  model: string;
  template: string;
  createdAt: string;
}

export default function PromptsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [prompts, setPrompts] = useState<PromptVersion[]>([]);
  const [projectName, setProjectName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [keyError, setKeyError] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [promptName, setPromptName] = useState('rag-system-prompt');
  const [model, setModel] = useState('gpt-4o-mini');
  const [template, setTemplate] = useState('You are a helpful assistant. Answer based on context.');

  async function loadData() {
    const pRes = await apiFetch('/api/projects').then((r) => r.json());
    const list: Project[] = pRes.projects || [];
    setProjects(list);
    if (list.length > 0 && !selectedProjectId) {
      setSelectedProjectId(list[0].id);
    }
    const prRes = await apiFetch('/api/prompts').then((r) => r.json());
    setPrompts(prRes.prompts || []);
  }

  useEffect(() => {
    loadData();
  }, []);

  async function createProject(e: React.FormEvent) {
    e.preventDefault();
    if (!projectName.trim()) return;
    const res = await apiFetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: projectName }),
    });
    if (!res.ok) return setKeyError('Could not create the project. Try again.');
    setKeyError('');
    setNewKey((await res.json()).key);
    setProjectName('');
    await loadData();
  }

  async function createKey(projectId: string) {
    const res = await apiFetch(`/api/projects/${projectId}/keys`, { method: 'POST' });
    if (!res.ok) return setKeyError('Could not create the key. Try again.');
    setKeyError('');
    setNewKey((await res.json()).key);
    await loadData();
  }

  async function revokeKey(key: ApiKey) {
    if (!window.confirm(`Revoke ${key.preview}? Apps using it will stop sending traces.`)) return;
    const res = await apiFetch(`/api/keys/${key.id}`, { method: 'DELETE' });
    if (!res.ok) return setKeyError('Could not revoke the key. Try again.');
    setKeyError('');
    setNewKey('');
    await loadData();
  }

  async function createPrompt(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProjectId) return;
    await apiFetch('/api/prompts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: selectedProjectId, name: promptName, model, template }),
    });
    await loadData();
  }

  return (
    <div className="space-y-8">
      <section className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-5">
        <h2 className="text-lg font-semibold">Projects &amp; API Keys</h2>
        <form onSubmit={createProject} className="mt-3 flex gap-2">
          <input
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder="New project name..."
            className="rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm"
          />
          <button className="rounded bg-sky-500 px-4 py-1.5 text-sm font-medium text-zinc-950">
            Create Project
          </button>
        </form>
        {keyError && <p role="alert" className="mt-3 text-sm text-red-400">{keyError}</p>}
        {newKey && (
          <div className="mt-3 rounded border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
            <p className="text-amber-300">Copy this key now. It will not be shown again.</p>
            <p className="mt-1 break-all font-mono text-xs text-emerald-400">{newKey}</p>
            <div className="mt-2 flex gap-4 text-xs">
              <button onClick={() => navigator.clipboard.writeText(newKey)} className="text-sky-400 hover:underline">
                Copy
              </button>
              <button onClick={() => setNewKey('')} className="text-zinc-400 hover:underline">
                Done
              </button>
            </div>
          </div>
        )}
        <div className="mt-4 space-y-2">
          {projects.map((p) => (
            <div key={p.id} className="rounded border border-zinc-800 bg-zinc-950 p-3 text-sm">
              <div className="font-medium">{p.name}</div>
              {p.apiKeys.map((k) => (
                <div key={k.id} className="mt-1 flex flex-wrap items-center gap-3 text-xs">
                  <span className="font-mono text-emerald-400">{k.preview}</span>
                  <span className="text-zinc-500">
                    {k.lastUsed ? `Last used ${new Date(k.lastUsed).toLocaleString()}` : 'Never used'}
                  </span>
                  <button onClick={() => revokeKey(k)} className="text-red-400 hover:underline">
                    Revoke
                  </button>
                </div>
              ))}
              <button onClick={() => createKey(p.id)} className="mt-2 text-xs text-sky-400 hover:underline">
                + New key
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-5">
        <h2 className="text-lg font-semibold">Prompt Versioning</h2>
        <form onSubmit={createPrompt} className="mt-3 space-y-3">
          <div className="grid gap-3 md:grid-cols-3">
            <select
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              className="rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <input
              value={promptName}
              onChange={(e) => setPromptName(e.target.value)}
              placeholder="Prompt name"
              className="rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm"
            />
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="Model"
              className="rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm"
            />
          </div>
          <textarea
            rows={3}
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            className="w-full rounded border border-zinc-700 bg-zinc-950 p-3 text-sm"
          />
          <button className="rounded bg-sky-500 px-4 py-1.5 text-sm font-medium text-zinc-950">
            Save New Version
          </button>
        </form>

        <div className="mt-5 space-y-2">
          {prompts.map((pr) => (
            <div key={pr.id} className="rounded border border-zinc-800 bg-zinc-950 p-3 text-sm">
              <div className="flex items-center justify-between">
                <span className="font-medium text-sky-400">
                  {pr.name} <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs">v{pr.version}</span>
                </span>
                <span className="text-xs text-zinc-400">{pr.model}</span>
              </div>
              <pre className="mt-2 whitespace-pre-wrap text-xs text-zinc-300">{pr.template}</pre>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
