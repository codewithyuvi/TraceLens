'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { BarChart } from '@/components/bar-chart';
import { PageHeader } from '@/components/page-header';
import { apiFetch } from '@/lib/api-fetch';
import { formatCost } from '@/lib/format';

interface Spend {
  cost: number;
  unpriced: boolean;
}
interface Overview {
  requests: number;
  errors: number;
  averageMs: number | null;
  spend: Spend | null;
  buckets: { bucket: string; requests: number; errors: number; cost: number }[];
  models: ({ model: string | null; calls: number; tokens: number } & Spend)[];
}

const RANGES = [
  ['1', 'Last 24 hours'],
  ['7', 'Last 7 days'],
  ['30', 'Last 30 days'],
] as const;

const count = (value: number) => value.toLocaleString('en-US');
const money = (cost: number) => formatCost({ cost, unpriced: false });
const duration = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

// Every day or hour of the range, so quiet ones show as a gap instead of being skipped
function fillBuckets(data: Overview, days: number) {
  const two = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  return Array.from({ length: days === 1 ? 24 : days }, (_, i) => {
    const back = (days === 1 ? 24 : days) - 1 - i;
    const date =
      days === 1
        ? new Date(now.getTime() - back * 3600_000)
        : new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    const key = days === 1 ? `${day} ${two(date.getHours())}` : day;
    return {
      label:
        days === 1
          ? `${two(date.getHours())}:00`
          : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      ...(data.buckets.find((b) => b.bucket === key) ?? { requests: 0, errors: 0, cost: 0 }),
    };
  });
}

export default function OverviewPage() {
  return (
    <Suspense>
      <OverviewFilters />
    </Suspense>
  );
}

function OverviewFilters() {
  const router = useRouter();
  const params = useSearchParams();
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const project = params.get('project') ?? '';
  const days = params.get('days') ?? '7';

  useEffect(() => {
    apiFetch('/api/projects')
      .then((r) => r.json())
      .then((data) => setProjects(data.projects || []))
      .catch(() => {}); // The numbers below report a server problem
  }, []);

  function setFilter(name: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    router.push(`/overview?${next}`);
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Overview" description="How your app is doing, and what its model calls cost.">
        <div className="flex flex-wrap gap-2">
          {projects.length > 0 && (
            <select
              aria-label="Project"
              value={project}
              onChange={(e) => setFilter('project', e.target.value)}
              className="field max-w-[12rem]"
            >
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          )}
          <select aria-label="Time" value={days} onChange={(e) => setFilter('days', e.target.value)} className="field">
            {RANGES.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </div>
      </PageHeader>
      <Numbers key={`${project} ${days}`} project={project} days={Number(days)} />
    </div>
  );
}

function Numbers({ project, days }: { project: string; days: number }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    apiFetch(`/api/overview?${new URLSearchParams({ project, days: String(days), tz })}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setData)
      .catch(() => setError(true));
  }, []);

  if (!data) {
    return (
      <div className={`panel px-4 py-10 text-center text-sm ${error ? 'text-bad' : 'text-muted'}`}>
        {error ? 'Could not load the overview. Check that the database is running, then try again.' : 'Loading...'}
      </div>
    );
  }
  if (data.requests === 0 && data.models.length === 0) {
    return (
      <div className="panel px-4 py-10 text-center text-sm text-muted">
        Your app sent no requests in this time.
      </div>
    );
  }

  const points = fillBuckets(data, days);
  const errorShare = data.requests > 0 ? (data.errors / data.requests) * 100 : 0;
  const tiles = [
    ['Requests', count(data.requests), ''],
    ['Estimated cost', formatCost(data.spend), ''],
    ['Failed requests', count(data.errors), data.errors > 0 ? `${errorShare.toFixed(1)}% of requests` : ''],
    ['Average time', data.averageMs === null ? '–' : duration(data.averageMs), ''],
  ];
  const topCost = Math.max(0, ...data.models.map((m) => m.cost));

  return (
    <>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map(([label, value, note]) => (
          <div key={label} className="panel p-4">
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="mt-1 font-display text-2xl font-bold tracking-tight">{value}</dd>
            {note && <dd className="text-xs text-muted">{note}</dd>}
          </div>
        ))}
      </dl>

      <div className="grid gap-3 lg:grid-cols-3">
        <BarChart title="Requests" points={points.map((p) => ({ label: p.label, value: p.requests }))} format={count} />
        <BarChart title="Cost" points={points.map((p) => ({ label: p.label, value: p.cost }))} format={money} />
        <BarChart title="Failed requests" points={points.map((p) => ({ label: p.label, value: p.errors }))} format={count} tone="bg-bad" />
      </div>

      <details className="panel">
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium">Show the charts as a table</summary>
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full text-left text-sm">
            <thead className="text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">{days === 1 ? 'Hour' : 'Day'}</th>
                <th className="px-4 py-2 text-right font-medium">Requests</th>
                <th className="px-4 py-2 text-right font-medium">Cost</th>
                <th className="px-4 py-2 text-right font-medium">Failed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {points.map((p) => (
                <tr key={p.label}>
                  <td className="px-4 py-2">{p.label}</td>
                  <td className="px-4 py-2 text-right font-mono text-xs">{count(p.requests)}</td>
                  <td className="px-4 py-2 text-right font-mono text-xs">{money(p.cost)}</td>
                  <td className="px-4 py-2 text-right font-mono text-xs">{count(p.errors)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <section className="panel">
        <div className="panel-head">
          <h2>Cost by model</h2>
          <Link href="/prices" className="text-link">Model prices</Link>
        </div>
        {data.models.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted">No model calls with token counts in this time.</p>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="border-b border-line text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Model</th>
                  <th className="px-4 py-2.5 text-right font-medium">Calls</th>
                  <th className="px-4 py-2.5 text-right font-medium">Tokens</th>
                  <th className="px-4 py-2.5 text-right font-medium">Cost</th>
                  <th className="w-1/4 px-4 py-2.5"><span className="sr-only">Share of the highest cost</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.models.map((m) => (
                  <tr key={m.model}>
                    <td className="break-all px-4 py-3">{m.model ?? 'No model name'}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs">{count(m.calls)}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs">{count(m.tokens)}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-xs">{formatCost(m)}</td>
                    <td className="px-4 py-3">
                      {m.cost > 0 ? (
                        <span className="block h-2 rounded-r bg-brand-bar" style={{ width: `${(m.cost / topCost) * 100}%`, minWidth: 2 }} />
                      ) : (
                        m.unpriced && m.model && (
                          <Link href={`/prices?${new URLSearchParams({ model: m.model })}`} className="text-link text-xs">Set price</Link>
                        )
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="max-w-prose text-xs text-muted">
        Costs are estimates from token counts and today&apos;s list prices. Your bill can differ, for example
        because of discounts or cached input.
        {data.spend?.unpriced && ' A "+" or "Unknown" means some calls have no price, or did not say how many tokens were input and output.'}
      </p>
    </>
  );
}
