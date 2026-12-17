'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/page-header';
import { apiFetch } from '@/lib/api-fetch';
import { formatCost, parseUtc, tracesUrl } from '@/lib/format';

interface TraceItem {
  trace_id: string;
  name: string;
  user_id: string | null;
  input: string;
  tags: string[];
  status: string;
  total_tokens: number;
  spend: { cost: number; unpriced: boolean } | null;
  latency_ms: number;
  timestamp: string;
}

// Set by clicking a value on a trace, so they are shown as labels that can be removed
const LINKED_FILTERS = [
  ['user', 'User'],
  ['session', 'Session'],
  ['tag', 'Tag'],
] as const;

export default function TracesPage() {
  return (
    <Suspense>
      <Traces />
    </Suspense>
  );
}

// The filters live in the page address, so the back button and bookmarks work
function Traces() {
  const router = useRouter();
  const params = useSearchParams();
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    apiFetch('/api/projects')
      .then((r) => r.json())
      .then((data) => setProjects(data.projects || []))
      .catch(() => {}); // The list below reports a server problem
  }, []);

  function setFilter(name: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    router.push(`/traces?${next}`);
  }

  const query = params.toString();

  return (
    <div className="space-y-6">
      <PageHeader title="Traces" description="The requests your app sent, newest first." />

      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <form
            key={params.get('q')}
            onSubmit={(e) => {
              e.preventDefault();
              setFilter('q', String(new FormData(e.currentTarget).get('q')).trim());
            }}
            className="flex max-w-full gap-2"
          >
            <input
              type="search"
              name="q"
              aria-label="Search traces"
              defaultValue={params.get('q') ?? ''}
              placeholder="Search name, user, input or output"
              className="field w-72 min-w-0"
            />
            <button type="submit" className="btn-secondary">Search</button>
          </form>
          {projects.length > 0 && (
            <select
              aria-label="Project"
              value={params.get('project') ?? ''}
              onChange={(e) => setFilter('project', e.target.value)}
              className="field max-w-[12rem]"
            >
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          )}
          <select
            aria-label="Status"
            value={params.get('status') ?? ''}
            onChange={(e) => setFilter('status', e.target.value)}
            className="field"
          >
            <option value="">Any status</option>
            <option value="ok">OK</option>
            <option value="error">Error</option>
          </select>
          <select
            aria-label="Time"
            value={params.get('hours') ?? ''}
            onChange={(e) => setFilter('hours', e.target.value)}
            className="field"
          >
            <option value="">Any time</option>
            <option value="1">Last hour</option>
            <option value="24">Last 24 hours</option>
            <option value="168">Last 7 days</option>
            <option value="720">Last 30 days</option>
          </select>
        </div>

        {query && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {LINKED_FILTERS.map(([name, label]) => {
              const value = params.get(name);
              return value && (
                <button
                  key={name}
                  onClick={() => setFilter(name, '')}
                  aria-label={`Remove filter ${label}: ${value}`}
                  className="tag-neutral max-w-full break-all text-left hover:underline"
                >
                  {label}: {value} ✕
                </button>
              );
            })}
            <Link href="/traces" className="text-link">Clear filters</Link>
          </div>
        )}
      </div>

      {/* A new key starts a fresh list, so a slow answer for old filters is never shown */}
      <TraceList key={query} query={query} />
    </div>
  );
}

function TraceList({ query }: { query: string }) {
  const [traces, setTraces] = useState<TraceItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load(before?: string) {
    setLoading(true);
    setError('');
    try {
      const search = new URLSearchParams(query);
      if (before) search.set('before', before);
      const res = await apiFetch(`/api/traces?${search}`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setTraces((shown) => (before ? [...shown, ...data.traces] : data.traces));
      setNext(data.next);
    } catch {
      setError('Could not load traces. Check that the database is running, then try again.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  if (traces.length === 0 && (loading || error || query)) {
    return (
      <div className={`panel px-4 py-10 text-center text-sm ${error ? 'text-bad' : 'text-muted'}`}>
        {loading ? 'Loading traces...' : error || 'No traces match these filters.'}
      </div>
    );
  }

  if (traces.length === 0) {
    return (
      <div className="panel px-6 py-10">
        <h2 className="font-display text-lg font-bold">No traces yet</h2>
        <p className="mt-1 max-w-prose text-sm text-muted">
          Create a project to get an API key, then wrap your model calls with the SDK. Each
          request will show up here.
        </p>
        <Link href="/keys" className="btn-primary mt-4">Get an API key</Link>
      </div>
    );
  }

  return (
    <>
      <div className="panel overflow-x-auto">
        <table className="w-full min-w-[820px] text-left text-sm">
          <thead className="border-b border-line bg-soft text-muted">
            <tr>
              <th className="px-4 py-2.5 font-medium">Name</th>
              <th className="px-4 py-2.5 font-medium">Input</th>
              <th className="px-4 py-2.5 font-medium">User</th>
              <th className="px-4 py-2.5 font-medium">Status</th>
              <th className="px-4 py-2.5 text-right font-medium">Tokens</th>
              <th className="px-4 py-2.5 text-right font-medium">Cost</th>
              <th className="px-4 py-2.5 text-right font-medium">Latency</th>
              <th className="px-4 py-2.5 font-medium">Time</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {traces.map((t) => (
              <tr key={t.trace_id} className="hover:bg-soft">
                <td className="px-4 py-3">
                  <Link href={`/traces/${t.trace_id}`} className="text-link">{t.name}</Link>
                  {t.tags.length > 0 && (
                    <span className="mt-1 flex max-w-[12rem] flex-wrap gap-1">
                      {t.tags.map((tag, i) => (
                        <Link key={i} href={tracesUrl('tag', tag)} className="tag-neutral max-w-full truncate hover:underline">
                          {tag}
                        </Link>
                      ))}
                    </span>
                  )}
                </td>
                <td className="max-w-[16rem] truncate px-4 py-3">{t.input}</td>
                <td className="max-w-[9rem] truncate px-4 py-3">
                  {t.user_id && (
                    <Link href={tracesUrl('user', t.user_id)} title={t.user_id} className="text-link">{t.user_id}</Link>
                  )}
                </td>
                <td className="px-4 py-3">
                  <span className={t.status === 'ok' ? 'tag-good' : 'tag-bad'}>
                    {t.status === 'ok' ? 'OK' : 'Error'}
                  </span>
                </td>
                <td className="px-4 py-3 text-right font-mono text-xs">{t.total_tokens}</td>
                <td className="px-4 py-3 text-right font-mono text-xs">{formatCost(t.spend)}</td>
                <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-xs">{t.latency_ms} ms</td>
                <td className="whitespace-nowrap px-4 py-3 text-xs text-muted">
                  {parseUtc(t.timestamp).toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {next && (
        <button onClick={() => load(next)} disabled={loading} className="btn-secondary">
          {loading ? 'Loading...' : 'Load older traces'}
        </button>
      )}
    </>
  );
}
