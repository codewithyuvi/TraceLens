'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/page-header';
import { apiFetch } from '@/lib/api-fetch';

interface ModelPrice {
  model: string;
  input: number;
  output: number;
  custom: boolean;
}

export default function PricesPage() {
  return (
    <Suspense>
      <Prices />
    </Suspense>
  );
}

function Prices() {
  const [prices, setPrices] = useState<ModelPrice[]>([]);
  const [model, setModel] = useState(useSearchParams().get('model') ?? '');
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [error, setError] = useState('');
  const inputField = useRef<HTMLInputElement>(null);

  async function loadPrices() {
    const res = await apiFetch('/api/prices');
    if (!res.ok) return setError('Could not load the prices. Try again.');
    const list: ModelPrice[] = (await res.json()).prices;
    setPrices(list.sort((a, b) => Number(b.custom) - Number(a.custom) || a.model.localeCompare(b.model)));
  }

  useEffect(() => {
    loadPrices();
  }, []);

  async function savePrice(e: React.FormEvent) {
    e.preventDefault();
    const res = await apiFetch('/api/prices', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: Number(input), output: Number(output) }),
    });
    if (!res.ok) return setError('Could not save. Enter a model name and two prices.');
    setError('');
    setModel('');
    setInput('');
    setOutput('');
    await loadPrices();
  }

  async function removePrice(name: string) {
    const res = await apiFetch(`/api/prices?${new URLSearchParams({ model: name })}`, { method: 'DELETE' });
    if (!res.ok) return setError('Could not remove the price. Try again.');
    setError('');
    await loadPrices();
  }

  function edit(price: ModelPrice) {
    setModel(price.model);
    setInput(String(price.input));
    setOutput(String(price.output));
    inputField.current?.focus();
  }

  return (
    <div className="space-y-6">
      <div className="text-sm text-muted">
        <Link href="/overview" className="text-link">Overview</Link> / Model prices
      </div>
      <PageHeader title="Model prices" description="US dollars per million tokens. A change also applies to past traces." />

      <form onSubmit={savePrice} className="panel flex flex-wrap items-end gap-3 p-4">
        <label className="min-w-0 flex-1 basis-56 text-sm font-medium">
          Model
          <input value={model} onChange={(e) => setModel(e.target.value)} required placeholder="my-model" className="field mt-1 w-full" />
        </label>
        <label className="text-sm font-medium">
          Input
          <input ref={inputField} type="number" min="0" step="any" value={input} onChange={(e) => setInput(e.target.value)} required className="field mt-1 block w-28" />
        </label>
        <label className="text-sm font-medium">
          Output
          <input type="number" min="0" step="any" value={output} onChange={(e) => setOutput(e.target.value)} required className="field mt-1 block w-28" />
        </label>
        <button className="btn-primary">Save price</button>
      </form>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}

      <div className="panel relative overflow-x-auto">
        <table className="w-full min-w-[480px] text-left text-sm">
          <thead className="border-b border-line bg-soft text-muted">
            <tr>
              <th className="px-4 py-2.5 font-medium">Model</th>
              <th className="px-4 py-2.5 text-right font-medium">Input</th>
              <th className="px-4 py-2.5 text-right font-medium">Output</th>
              <th className="px-4 py-2.5"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {prices.map((p) => (
              <tr key={p.model}>
                <td className="break-all px-4 py-2.5">
                  {p.model} {p.custom && <span className="tag-neutral ml-1">Your price</span>}
                </td>
                <td className="px-4 py-2.5 text-right font-mono text-xs">${p.input}</td>
                <td className="px-4 py-2.5 text-right font-mono text-xs">${p.output}</td>
                <td className="space-x-4 whitespace-nowrap px-4 py-2.5 text-right">
                  {p.custom && (
                    <button onClick={() => removePrice(p.model)} className="font-medium text-bad hover:underline">Remove</button>
                  )}
                  <button onClick={() => edit(p)} className="text-link">Edit</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
