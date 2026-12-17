'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { apiFetch } from '@/lib/api-fetch';
import { formatCost, parseUtc, prettyText, tracesUrl } from '@/lib/format';

interface Spend {
  cost: number;
  unpriced: boolean;
}

interface TraceDetail {
  spend: Spend | null;
  name: string;
  user_id: string | null;
  session_id: string | null;
  metadata: string;
  tags: string[];
  input: string;
  output: string;
  status: string;
  total_tokens: number;
  latency_ms: number;
  timestamp: string;
}

interface Observation {
  spend: Spend | null;
  span_id: string;
  parent_span_id: string | null;
  type: string;
  name: string;
  model: string | null;
  input: string;
  output: string;
  metadata: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  status: string;
  latency_ms: number;
  start_time: string;
}

// Puts each step under its parent, keeping start order between siblings
function orderSteps(observations: Observation[]) {
  const ids = new Set(observations.map((o) => o.span_id));
  const children = new Map<string, Observation[]>();
  for (const o of observations) {
    const parent = o.parent_span_id && ids.has(o.parent_span_id) ? o.parent_span_id : '';
    children.set(parent, [...(children.get(parent) ?? []), o]);
  }

  const ordered: { obs: Observation; depth: number }[] = [];
  const seen = new Set<string>();
  const visit = (parent: string, depth: number) => {
    for (const obs of children.get(parent) ?? []) {
      if (seen.has(obs.span_id)) continue;
      seen.add(obs.span_id);
      ordered.push({ obs, depth });
      visit(obs.span_id, depth + 1);
    }
  };
  visit('', 0);
  // Steps that name each other as parent have no root, so list them flat
  for (const obs of observations) {
    if (!seen.has(obs.span_id)) ordered.push({ obs, depth: 0 });
  }
  return ordered;
}

function Block({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="mb-1 text-xs text-muted">{label}</p>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-surface p-3 font-mono text-xs leading-relaxed">
        {value ? prettyText(value) : <span className="text-muted">Nothing recorded</span>}
      </pre>
    </div>
  );
}

const hasMetadata = (value: string) => value !== '' && value !== '{}';

export default function TraceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [trace, setTrace] = useState<TraceDetail | null>(null);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [selectedId, setSelectedId] = useState('');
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

  if (loading) return <p className="text-muted">Loading trace...</p>;
  if (!trace) {
    return (
      <div className="space-y-3">
        <p className="text-bad">Trace not found.</p>
        <Link href="/traces" className="text-link text-sm">Back to traces</Link>
      </div>
    );
  }

  const traceStart = parseUtc(trace.timestamp).getTime();
  const offsetOf = (obs: Observation) => Math.max(0, parseUtc(obs.start_time).getTime() - traceStart);
  const total = Math.max(1, trace.latency_ms, ...observations.map((o) => offsetOf(o) + o.latency_ms));
  const steps = orderSteps(observations);
  // Open on the first failed step, since that is usually what someone came to read
  const selected =
    observations.find((o) => o.span_id === selectedId) ??
    steps.find((s) => s.obs.status !== 'ok')?.obs ??
    steps[0]?.obs;

  const columns = 'grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_4.5rem] items-center gap-3 px-4 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_4.5rem]';

  return (
    <div className="space-y-5">
      <div className="text-sm text-muted">
        <Link href="/traces" className="text-link">Traces</Link> / {trace.name}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold tracking-tight">{trace.name}</h1>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 whitespace-nowrap text-sm text-muted">
          <span className={trace.status === 'ok' ? 'tag-good' : 'tag-bad'}>
            {trace.status === 'ok' ? 'OK' : 'Error'}
          </span>
          <span>{trace.latency_ms} ms</span>
          <span>{trace.total_tokens} tokens</span>
          {trace.spend && <span>Cost {formatCost(trace.spend)}</span>}
          <span>{parseUtc(trace.timestamp).toLocaleString()}</span>
        </div>
      </div>

      {(trace.user_id || trace.session_id || trace.tags.length > 0) && (
        <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-2 text-sm">
          {trace.user_id && (
            <div className="flex gap-2">
              <dt className="text-muted">User</dt>
              <dd><Link href={tracesUrl('user', trace.user_id)} className="text-link break-all">{trace.user_id}</Link></dd>
            </div>
          )}
          {trace.session_id && (
            <div className="flex gap-2">
              <dt className="text-muted">Session</dt>
              <dd><Link href={tracesUrl('session', trace.session_id)} className="text-link break-all">{trace.session_id}</Link></dd>
            </div>
          )}
          {trace.tags.length > 0 && (
            <div className="flex gap-2">
              <dt className="text-muted">Tags</dt>
              <dd className="flex flex-wrap gap-1">
                {trace.tags.map((tag, i) => (
                  <Link key={i} href={tracesUrl('tag', tag)} className="tag-neutral break-all hover:underline">{tag}</Link>
                ))}
              </dd>
            </div>
          )}
        </dl>
      )}

      <div className="panel grid gap-4 p-4 md:grid-cols-2">
        <Block label="Input" value={trace.input} />
        <Block label="Output" value={trace.output} />
        {hasMetadata(trace.metadata) && (
          <div className="md:col-span-2">
            <Block label="Metadata" value={trace.metadata} />
          </div>
        )}
      </div>

      {!selected ? (
        <div className="panel px-4 py-8 text-center text-sm text-muted">
          This trace has no recorded steps.
        </div>
      ) : (
        <div className="panel grid lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <div className="border-b border-line lg:border-b-0 lg:border-r">
            <div className={`${columns} border-b border-line py-2 font-mono text-[11px] text-muted`}>
              <span>Step</span>
              <span className="flex justify-between">
                <span>0</span>
                <span className="hidden sm:inline">{Math.round(total / 2)}</span>
                <span>{total} ms</span>
              </span>
              <span />
            </div>
            {steps.map(({ obs, depth }) => {
              const left = Math.min(99, (offsetOf(obs) / total) * 100);
              const width = Math.max(1, Math.min(100 - left, (obs.latency_ms / total) * 100));
              const failed = obs.status !== 'ok';

              return (
                <button
                  key={obs.span_id}
                  onClick={() => setSelectedId(obs.span_id)}
                  aria-pressed={obs.span_id === selected.span_id}
                  className={`${columns} w-full border-b border-line py-2.5 text-left last:border-b-0 ${obs.span_id === selected.span_id ? 'bg-gold-soft' : 'hover:bg-soft'
                    }`}
                >
                  <span className="min-w-0" style={{ paddingLeft: Math.min(depth, 6) * 12 }}>
                    <span className={`block truncate text-sm ${failed ? 'text-bad' : ''}`}>{obs.name}</span>
                    <span className="block truncate text-xs text-muted">{obs.model || obs.type}</span>
                  </span>
                  <span className="block h-3 bg-soft">
                    <span
                      className={`block h-3 rounded-sm ${failed ? 'bg-bad' : 'bg-brand-bar'}`}
                      style={{ marginLeft: `${left}%`, width: `${width}%` }}
                    />
                  </span>
                  <span className="text-right font-mono text-xs text-muted">{obs.latency_ms} ms</span>
                </button>
              );
            })}
          </div>

          <div className="min-w-0 space-y-3 p-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="break-all font-semibold">{selected.name}</h2>
                <span className="tag-neutral">{selected.type}</span>
                {selected.status !== 'ok' && <span className="tag-bad">Error</span>}
              </div>
              <p className="mt-1 text-xs text-muted">
                {[
                  selected.model,
                  `${selected.latency_ms} ms`,
                  selected.total_tokens > 0 &&
                  `${selected.total_tokens} tokens (${selected.prompt_tokens} in, ${selected.completion_tokens} out)`,
                  selected.spend && `cost ${formatCost(selected.spend)}`,
                ]
                  .filter(Boolean)
                  .join(', ')}
              </p>
            </div>
            <Block label="Input" value={selected.input} />
            <Block label="Output" value={selected.output} />
            {hasMetadata(selected.metadata) && <Block label="Metadata" value={selected.metadata} />}
          </div>
        </div>
      )}
    </div>
  );
}
