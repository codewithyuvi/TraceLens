'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';

interface Result {
    output: string;
    score: number;
    reasoning: string;
    item: { id: string; input: string };
}
interface Run {
    promptVersion: { id: string; name: string; version: number; model: string };
    results: Result[];
}

// The judge does not give exactly the same score every time
const SAME_WITHIN = 0.05;

const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_2.75rem_2.75rem_4.5rem] items-center gap-x-3';

function changeOf(before: number, after: number) {
    const change = after - before;
    if (Math.abs(change) < SAME_WITHIN) return 'Same';
    return change > 0 ? 'Better' : 'Worse';
}

const TAGS = { Better: 'tag-good', Worse: 'tag-bad', Same: 'tag-neutral' };

function average(scores: number[]) {
    return scores.reduce((sum, score) => sum + score, 0) / scores.length;
}

// Two prompt versions side by side, question by question.
// refreshKey changes when there are new results to load.
export function ComparePanel({ datasetId, refreshKey }: { datasetId: string; refreshKey: string }) {
    const [runs, setRuns] = useState<Run[]>([]);
    // The ids of the two prompt versions the user picked
    const [picks, setPicks] = useState(['', '']);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let current = true;
        apiFetch(`/api/evals/compare?${new URLSearchParams({ datasetId })}`)
            .then((r) => (r.ok ? r.json() : Promise.reject()))
            .then((data) => {
                if (!current) return;
                setRuns(data.runs);
                setFailed(false);
            })
            .catch(() => current && setFailed(true));
        return () => {
            current = false;
        };
    }, [datasetId, refreshKey]);

    if (failed) return <p role="alert" className="text-sm text-bad">Could not load the comparison. Reload the page.</p>;
    if (runs.length < 2) {
        return (
            <section className="panel">
                <h2 className="panel-head">Compare two versions</h2>
                <p className="px-4 py-3 text-sm text-muted">
                    Run an eval with two prompt versions on this dataset to see their scores side by side.
                </p>
            </section>
        );
    }

    // Until the user picks, compare the version that ran last with another one of the same prompt
    const [last, ...others] = runs;
    const other = others.find((r) => r.promptVersion.name === last.promptVersion.name) ?? others[0];
    const lastIsNewer =
        other.promptVersion.name !== last.promptVersion.name || last.promptVersion.version > other.promptVersion.version;
    const picked = picks.map((id) => runs.find((r) => r.promptVersion.id === id));
    const [before, after] = picked[0] && picked[1] ? [picked[0], picked[1]] : lastIsNewer ? [other, last] : [last, other];

    const samePrompt = before.promptVersion.name === after.promptVersion.name;
    const beforeLabel = samePrompt ? `v${before.promptVersion.version}` : 'First';
    const afterLabel = samePrompt ? `v${after.promptVersion.version}` : 'Second';

    // Only questions that both versions answered can be compared
    const rows = after.results.flatMap((b) => {
        const a = before.results.find((r) => r.item.id === b.item.id);
        return a ? [{ a, b, change: changeOf(a.score, b.score) } as const] : [];
    });
    const skipped = before.results.length + after.results.length - 2 * rows.length;
    const count = (change: string) => rows.filter((r) => r.change === change).length;

    const picker = (label: string, value: Run, other: Run, onPick: (id: string) => void) => (
        <select aria-label={label} value={value.promptVersion.id} onChange={(e) => onPick(e.target.value)} className="field max-w-full">
            {runs.map((r) => (
                <option key={r.promptVersion.id} value={r.promptVersion.id} disabled={r === other}>
                    {r.promptVersion.name} v{r.promptVersion.version} ({r.promptVersion.model})
                </option>
            ))}
        </select>
    );

    return (
        <section className="panel">
            <h2 className="panel-head">Compare two versions</h2>
            <div className="flex flex-wrap items-center gap-3 p-4 text-sm">
                {picker('First version', before, after, (id) => setPicks([id, after.promptVersion.id]))}
                <span className="text-muted">with</span>
                {picker('Second version', after, before, (id) => setPicks([before.promptVersion.id, id]))}
            </div>

            {rows.length === 0 ? (
                <p className="border-t border-line px-4 py-3 text-sm text-muted">
                    These two versions were not run on the same questions. Run both again to compare them.
                </p>
            ) : (
                <>
                    <div className={`${COLUMNS} border-y border-line px-4 py-2 text-sm text-muted`}>
                        <span>Question</span>
                        <span className="text-right">{beforeLabel}</span>
                        <span className="text-right">{afterLabel}</span>
                        <span>Change</span>
                    </div>
                    <div className="divide-y divide-line">
                        {rows.map(({ a, b, change }) => (
                            <details key={b.item.id}>
                                <summary className={`${COLUMNS} cursor-pointer px-4 py-3 text-sm hover:bg-soft`}>
                                    <span className="break-words">{b.item.input}</span>
                                    <span className="text-right font-mono">{a.score.toFixed(2)}</span>
                                    <span className="text-right font-mono">{b.score.toFixed(2)}</span>
                                    <span className={`${TAGS[change]} justify-self-start`}>{change}</span>
                                </summary>
                                <div className="grid gap-4 px-4 pb-4 text-xs text-muted sm:grid-cols-2">
                                    {[[beforeLabel, a] as const, [afterLabel, b] as const].map(([label, result]) => (
                                        <div key={label} className="min-w-0 space-y-1">
                                            <p className="font-semibold text-ink">{label}</p>
                                            <p className="whitespace-pre-wrap break-words">Answer: {result.output}</p>
                                            <p className="break-words">Judge: {result.reasoning}</p>
                                        </div>
                                    ))}
                                </div>
                            </details>
                        ))}
                        <div className={`${COLUMNS} px-4 py-3 text-sm font-semibold`}>
                            <span>Average</span>
                            <span className="text-right font-mono">{average(rows.map((r) => r.a.score)).toFixed(2)}</span>
                            <span className="text-right font-mono">{average(rows.map((r) => r.b.score)).toFixed(2)}</span>
                        </div>
                    </div>
                    <p className="border-t border-line px-4 py-3 text-xs text-muted">
                        {count('Better')} better, {count('Worse')} worse, {count('Same')} the same. Click a question to see both answers.
                        {skipped > 0 && ' Questions that only one version answered are left out.'}
                    </p>
                </>
            )}
        </section>
    );
}
