'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';
import { useParams } from 'next/navigation';
import Link from 'next/link';

interface TraceDetail {
  trace_id: string;
  name: string;
  input: string;
  output: string;
  status: string;
  total_tokens: number;
  latency_ms: number;
  timestamp: string;
}

interface Observation {
  span_id: string;
  type: string;
  name: string;
  model: string | null;
  input: string;
  output: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  latency_ms: number;
  start_time: string;
}

export default function TraceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [trace, setTrace] = useState<TraceDetail | null>(null);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch(`/api/traces/${id}`)
      .then((r) => r.json())
      .then((data) => {
        setTrace(data.trace || null);
        setObservations(data.observations || []);
      })
      .finally(() => setLoading(false));
  }, [id]);

  if (loading) return <p className="text-zinc-400">Loading trace timeline...</p>;
  if (!trace) return <p className="text-red-400">Trace not found.</p>;

  const traceStartMs = new Date(trace.timestamp + 'Z').getTime();
  const totalDuration = Math.max(trace.latency_ms, 1);

  return (
    <div className="space-y-6">
      <Link href="/" className="text-sm text-sky-400 hover:underline">
        &larr; Back to Traces
      </Link>

      <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">{trace.name}</h1>
          <div className="flex gap-4 text-sm text-zinc-400">
            <span>Tokens: <strong className="text-zinc-200">{trace.total_tokens}</strong></span>
            <span>Latency: <strong className="text-zinc-200">{trace.latency_ms} ms</strong></span>
          </div>
        </div>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div>
            <p className="text-xs uppercase text-zinc-400">Input</p>
            <pre className="mt-1 overflow-x-auto rounded bg-zinc-950 p-3 text-xs text-zinc-200">
              {trace.input}
            </pre>
          </div>
          <div>
            <p className="text-xs uppercase text-zinc-400">Output</p>
            <pre className="mt-1 overflow-x-auto rounded bg-zinc-950 p-3 text-xs text-zinc-200">
              {trace.output}
            </pre>
          </div>
        </div>
      </div>

      <div className="space-y-3">
        <h2 className="text-lg font-medium">Step-by-Step Timeline ({observations.length} steps)</h2>
        {observations.map((obs) => {
          const offsetMs = Math.max(0, new Date(obs.start_time + 'Z').getTime() - traceStartMs);
          const leftPct = Math.min(90, (offsetMs / totalDuration) * 100);
          const widthPct = Math.max(4, Math.min(100 - leftPct, (obs.latency_ms / totalDuration) * 100));

          return (
            <div key={obs.span_id} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
              <div className="flex items-center justify-between text-sm">
                <div className="flex items-center gap-2">
                  <span className="rounded bg-sky-500/20 px-2 py-0.5 text-xs font-medium text-sky-300">
                    {obs.type}
                  </span>
                  <span className="font-medium">{obs.name}</span>
                  {obs.model && <span className="text-xs text-zinc-400">({obs.model})</span>}
                </div>
                <span className="text-xs text-zinc-400">
                  {obs.latency_ms} ms &middot; {obs.total_tokens} tokens
                </span>
              </div>

              <div className="mt-2 h-2 w-full rounded bg-zinc-800">
                <div
                  className="h-2 rounded bg-sky-500"
                  style={{ marginLeft: `${leftPct}%`, width: `${widthPct}%` }}
                />
              </div>

              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <pre className="overflow-x-auto rounded bg-zinc-950 p-2 text-xs text-zinc-300">
                  In: {obs.input}
                </pre>
                <pre className="overflow-x-auto rounded bg-zinc-950 p-2 text-xs text-zinc-300">
                  Out: {obs.output}
                </pre>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
