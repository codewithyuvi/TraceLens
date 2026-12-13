'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/page-header';
import { apiFetch } from '@/lib/api-fetch';
import { parseUtc } from '@/lib/format';

interface TraceItem {
  trace_id: string;
  name: string;
  input: string;
  status: string;
  total_tokens: number;
  latency_ms: number;
  timestamp: string;
}

export default function TracesPage() {
  const [traces, setTraces] = useState<TraceItem[]>([]);
  const [search, setSearch] = useState('');
  const [searched, setSearched] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function loadTraces(query = '') {
    setLoading(true);
    setError('');
    try {
      const url = query ? `/api/traces?q=${encodeURIComponent(query)}` : '/api/traces';
      const res = await apiFetch(url);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setTraces(data.traces || []);
      setSearched(query);
    } catch {
      setError('Could not load traces. Check that the database is running, then try again.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadTraces();
  }, []);

  const message = loading
    ? 'Loading traces...'
    : error
      ? error
      : traces.length === 0 && searched
        ? `No traces match "${searched}".`
        : '';

  return (
    <div className="space-y-6">
      <PageHeader title="Traces" description="The last 50 requests your app sent, newest first.">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadTraces(search.trim());
          }}
          className="flex gap-2"
        >
          <input
            type="search"
            aria-label="Search traces"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, input or output"
            className="field w-64 max-w-full"
          />
          <button type="submit" className="btn-secondary">Search</button>
        </form>
      </PageHeader>

      {!message && traces.length === 0 ? (
        <div className="panel px-6 py-10">
          <h2 className="font-display text-lg font-bold">No traces yet</h2>
          <p className="mt-1 max-w-prose text-sm text-muted">
            Create a project to get an API key, then wrap your model calls with the SDK. Each
            request will show up here.
          </p>
          <Link href="/keys" className="btn-primary mt-4">Get an API key</Link>
        </div>
      ) : (
        <div className="panel overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="border-b border-line bg-soft text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Input</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 text-right font-medium">Tokens</th>
                <th className="px-4 py-2.5 text-right font-medium">Latency</th>
                <th className="px-4 py-2.5 font-medium">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {message ? (
                <tr>
                  <td colSpan={6} className={`px-4 py-8 text-center ${error ? 'text-bad' : 'text-muted'}`}>
                    {message}
                  </td>
                </tr>
              ) : (
                traces.map((t) => (
                  <tr key={t.trace_id} className="hover:bg-soft">
                    <td className="px-4 py-3">
                      <Link href={`/traces/${t.trace_id}`} className="text-link">{t.name}</Link>
                    </td>
                    <td className="max-w-[18rem] truncate px-4 py-3">{t.input}</td>
                    <td className="px-4 py-3">
                      <span className={t.status === 'ok' ? 'tag-good' : 'tag-bad'}>
                        {t.status === 'ok' ? 'OK' : 'Error'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs">{t.total_tokens}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-xs">{t.latency_ms} ms</td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-muted">
                      {parseUtc(t.timestamp).toLocaleString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
