'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/page-header';
import { apiFetch } from '@/lib/api-fetch';

interface Project {
  id: string;
  name: string;
}
interface PromptVersion {
  id: string;
  projectId: string;
  name: string;
  version: number;
  model: string;
  template: string;
  isActive: boolean;
}

export default function PromptsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [prompts, setPrompts] = useState<PromptVersion[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [promptName, setPromptName] = useState('rag-system-prompt');
  const [model, setModel] = useState('gpt-4o-mini');
  const [template, setTemplate] = useState('You are a helpful assistant. Answer based on context.');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  async function loadData() {
    const [pRes, prRes] = await Promise.all([
      apiFetch('/api/projects').then((r) => r.json()),
      apiFetch('/api/prompts').then((r) => r.json()),
    ]);
    const list: Project[] = pRes.projects || [];
    setProjects(list);
    setSelectedProjectId((current) => current || (list[0]?.id ?? ''));
    setPrompts(prRes.prompts || []);
    setLoading(false);
  }

  useEffect(() => {
    loadData();
  }, []);

  async function createPrompt(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProjectId) return;
    const res = await apiFetch('/api/prompts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: selectedProjectId, name: promptName, model, template }),
    });
    if (!res.ok) return setError('Could not save. Fill in the name and the prompt text.');
    setError('');
    await loadData();
  }

  async function makeLive(id: string) {
    const res = await apiFetch(`/api/prompts/${id}/activate`, { method: 'POST' });
    if (!res.ok) return setError('Could not change the live version. Try again.');
    setError('');
    await loadData();
  }

  const shown = prompts.filter((p) => p.projectId === selectedProjectId);

  return (
    <div className="space-y-6">
      <PageHeader title="Prompts" description="Saving a prompt with the same name adds a new version. Your app gets the live one.">
        {projects.length > 0 && (
          <select
            aria-label="Project"
            value={selectedProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
            className="field"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        )}
      </PageHeader>

      {!loading && projects.length === 0 ? (
        <div className="panel px-6 py-10 text-sm text-muted">
          Prompts belong to a project. <Link href="/keys" className="text-link">Create a project</Link> first.
        </div>
      ) : (
        <>
          {error && <p role="alert" className="text-sm text-bad">{error}</p>}

          <form onSubmit={createPrompt} className="panel space-y-3 p-4">
            <div className="grid gap-3 md:grid-cols-2">
              <label className="text-sm font-medium">
                Name
                <input value={promptName} onChange={(e) => setPromptName(e.target.value)} className="field mt-1 w-full" />
              </label>
              <label className="text-sm font-medium">
                Model
                <input value={model} onChange={(e) => setModel(e.target.value)} className="field mt-1 w-full" />
              </label>
            </div>
            <label className="block text-sm font-medium">
              Prompt
              <textarea
                rows={4}
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
                className="field mt-1 w-full font-mono text-xs"
              />
            </label>
            <button className="btn-primary">Save new version</button>
          </form>

          {shown.map((pr) => (
            <article key={pr.id} className="panel">
              <div className="panel-head">
                <span>
                  {pr.name} <span className="tag-neutral ml-1">v{pr.version}</span>
                  {pr.isActive && <span className="tag-good ml-1">Live</span>}
                </span>
                <span className="flex items-center gap-4">
                  <span className="font-mono text-xs font-normal text-muted">{pr.model}</span>
                  {!pr.isActive && (
                    <button onClick={() => makeLive(pr.id)} className="text-link">Make live</button>
                  )}
                </span>
              </div>
              <pre className="whitespace-pre-wrap break-words px-4 py-3 font-mono text-xs leading-relaxed">{pr.template}</pre>
            </article>
          ))}
        </>
      )}
    </div>
  );
}
