'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';
import Link from 'next/link';

interface TraceItem {
  trace_id: string;
  name: string;
  user_id: string | null;
  input: string;
  output: string;
  status: string;
  total_tokens: number;
  latency_ms: number;
  timestamp: string;
}

export default function TracesPage() {
  const [traces, setTraces] = useState<TraceItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  async function loadTraces(query = '') {
    setLoading(true);
    try {
      const url = query ? `/api/traces?q=${encodeURIComponent(query)}` : '/api/traces';
      const res = await apiFetch(url);
      const data = await res.json();
      setTraces(data.traces || []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadTraces();
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Traces</h1>
          <p className="text-sm text-zinc-400">
            Search and inspect every LLM request captured by the SDK.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadTraces(search);
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, input, output..."
            className="w-64 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm focus:border-sky-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-md bg-sky-500 px-4 py-1.5 text-sm font-medium text-zinc-950 hover:bg-sky-400"
          >
            Search
          </button>
        </form>
      </div>

      <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/50">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-zinc-800 bg-zinc-900 text-xs uppercase text-zinc-400">
            <tr>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Input</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Tokens</th>
              <th className="px-4 py-3">Latency</th>
              <th className="px-4 py-3">Timestamp</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-zinc-500">
                  Loading traces...
                </td>
              </tr>
            ) : traces.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-zinc-500">
                  No traces found yet. Send a trace using the SDK!
                </td>
              </tr>
            ) : (
              traces.map((t) => (
                <tr key={t.trace_id} className="hover:bg-zinc-800/50">
                  <td className="px-4 py-3 font-medium text-sky-400">
                    <Link href={`/traces/${t.trace_id}`} className="hover:underline">
                      {t.name}
                    </Link>
                  </td>
                  <td className="max-w-xs truncate px-4 py-3 text-zinc-300">{t.input}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded px-2 py-0.5 text-xs font-medium ${
                        t.status === 'ok'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-red-500/15 text-red-400'
                      }`}
                    >
                      {t.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-zinc-300">{t.total_tokens}</td>
                  <td className="px-4 py-3 text-zinc-300">{t.latency_ms} ms</td>
                  <td className="px-4 py-3 text-xs text-zinc-400">
                    {new Date(t.timestamp + 'Z').toLocaleString()}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
