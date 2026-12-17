'use client';

import { useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';
import { EditableName } from './editable-name';

interface Question {
    id: string;
    input: string;
    expectedOutput: string;
    criteria: string | null;
}

// The questions of one dataset, with everything that can be changed about it
export function DatasetPanel({
    dataset,
    onChanged,
    onError,
}: {
    dataset: { id: string; name: string; items: Question[] };
    onChanged: () => Promise<void>;
    onError: (message: string) => void;
}) {
    const [editing, setEditing] = useState<Question | null>(null);

    async function send(method: 'PATCH' | 'DELETE', path: string, body?: object) {
        const res = await apiFetch(`/api/datasets/${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body && JSON.stringify(body),
        });
        onError(res.ok ? '' : 'Could not save the change. Try again.');
        if (res.ok) await onChanged();
        return res.ok;
    }

    async function deleteDataset() {
        if (!window.confirm(`Delete "${dataset.name}" with all its questions and eval results? This cannot be undone.`)) return;
        await send('DELETE', dataset.id);
    }

    async function deleteQuestion(item: Question) {
        if (!window.confirm(`Delete "${item.input}"? Its results also disappear from past evals, but their average scores stay the same. This cannot be undone.`)) return;
        await send('DELETE', `items/${item.id}`);
    }

    async function saveQuestion(e: React.FormEvent) {
        e.preventDefault();
        if (!editing) return;
        const { id, input, expectedOutput, criteria } = editing;
        if (await send('PATCH', `items/${id}`, { input, expectedOutput, criteria: criteria ?? '' })) setEditing(null);
    }

    return (
        <section className="panel">
            <div className="panel-head">
                <EditableName name={dataset.name} onSave={(name) => send('PATCH', dataset.id, { name })} />
                <button onClick={deleteDataset} className="font-medium text-bad hover:underline">Delete dataset</button>
            </div>
            {dataset.items.length === 0 && (
                <p className="px-4 py-3 text-sm text-muted">No questions in this dataset yet.</p>
            )}
            <ul className="divide-y divide-line">
                {dataset.items.map((item) => (
                    <li key={item.id} className="px-4 py-3 text-sm">
                        {editing?.id === item.id ? (
                            <form onSubmit={saveQuestion} className="space-y-2">
                                <input
                                    autoFocus
                                    required
                                    aria-label="Question"
                                    value={editing.input}
                                    onChange={(e) => setEditing({ ...editing, input: e.target.value })}
                                    className="field w-full"
                                />
                                <textarea
                                    required
                                    aria-label="Expected answer"
                                    rows={2}
                                    value={editing.expectedOutput}
                                    onChange={(e) => setEditing({ ...editing, expectedOutput: e.target.value })}
                                    className="field w-full"
                                />
                                <input
                                    aria-label="Scoring rule"
                                    value={editing.criteria ?? ''}
                                    onChange={(e) => setEditing({ ...editing, criteria: e.target.value })}
                                    placeholder="Scoring rule (optional)"
                                    className="field w-full"
                                />
                                <p className="text-xs text-muted">Past evals will show the new text but keep their old scores.</p>
                                <div className="flex gap-2">
                                    <button className="btn-primary">Save</button>
                                    <button type="button" onClick={() => setEditing(null)} className="btn-secondary">Cancel</button>
                                </div>
                            </form>
                        ) : (
                            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                                <div className="min-w-0 flex-1 basis-64">
                                    <p className="break-words">{item.input}</p>
                                    <p className="mt-1 break-words text-xs text-muted">Expected: {item.expectedOutput}</p>
                                    {item.criteria && (
                                        <p className="mt-1 break-words text-xs text-muted">Rule: {item.criteria}</p>
                                    )}
                                </div>
                                <span className="flex gap-4">
                                    <button onClick={() => setEditing(item)} className="text-link">Edit</button>
                                    <button onClick={() => deleteQuestion(item)} className="font-medium text-bad hover:underline">Delete</button>
                                </span>
                            </div>
                        )}
                    </li>
                ))}
            </ul>
        </section>
    );
}
