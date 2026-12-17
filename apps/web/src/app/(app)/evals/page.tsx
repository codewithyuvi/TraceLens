'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ComparePanel } from '@/components/compare-panel';
import { DatasetPanel } from '@/components/dataset-panel';
import { PageHeader } from '@/components/page-header';
import { apiFetch } from '@/lib/api-fetch';

// The same default the CI gate uses (scripts/ci-eval.mjs)
const PASS_SCORE = 0.7;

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
}
interface DatasetItem {
    id: string;
    input: string;
    expectedOutput: string;
    criteria: string | null;
}
interface GoldenDataset {
    id: string;
    projectId: string;
    name: string;
    items: DatasetItem[];
}
interface EvalResult {
    id: string;
    output: string;
    score: number;
    reasoning: string;
    item: DatasetItem;
}
interface EvalRun {
    id: string;
    projectId: string;
    status: string;
    avgScore: number | null;
    error: string | null;
    createdAt: string;
    promptVersion: PromptVersion;
    dataset: GoldenDataset;
    results: EvalResult[];
}

export default function EvalsPage() {
    const [projects, setProjects] = useState<Project[]>([]);
    const [prompts, setPrompts] = useState<PromptVersion[]>([]);
    const [datasets, setDatasets] = useState<GoldenDataset[]>([]);
    const [evalRuns, setEvalRuns] = useState<EvalRun[]>([]);

    const [selectedProjectId, setSelectedProjectId] = useState('');
    const [datasetName, setDatasetName] = useState('RAG Core Questions');
    const [selectedDatasetId, setSelectedDatasetId] = useState('');
    const [selectedPromptId, setSelectedPromptId] = useState('');

    const [questionInput, setQuestionInput] = useState('What is Kafka?');
    const [expectedOutput, setExpectedOutput] = useState(
        'Kafka is a distributed event streaming platform.'
    );
    const [criteria, setCriteria] = useState('');
    const [running, setRunning] = useState(false);
    const [error, setError] = useState('');
    const [hasKey, setHasKey] = useState(true);
    const [loading, setLoading] = useState(true);

    // A dataset and a prompt can only be evaluated within their own project
    const projectDatasets = datasets.filter((d) => d.projectId === selectedProjectId);
    const projectPrompts = prompts.filter((p) => p.projectId === selectedProjectId);
    const projectRuns = evalRuns.filter((r) => r.projectId === selectedProjectId);
    const datasetId = projectDatasets.some((d) => d.id === selectedDatasetId)
        ? selectedDatasetId
        : (projectDatasets[0]?.id ?? '');
    const dataset = projectDatasets.find((d) => d.id === datasetId);
    const promptId = projectPrompts.some((p) => p.id === selectedPromptId)
        ? selectedPromptId
        : (projectPrompts[0]?.id ?? '');

    async function loadAll() {
        const [pRes, prRes, dRes, eRes, kRes] = await Promise.all([
            apiFetch('/api/projects').then((r) => r.json()),
            apiFetch('/api/prompts').then((r) => r.json()),
            apiFetch('/api/datasets').then((r) => r.json()),
            apiFetch('/api/evals').then((r) => r.json()),
            apiFetch('/api/provider-keys').then((r) => r.json()),
        ]);

        const pList: Project[] = pRes.projects || [];
        setProjects(pList);
        setPrompts(prRes.prompts || []);
        setDatasets(dRes.datasets || []);
        setEvalRuns(eRes.evalRuns || []);
        setHasKey(kRes.keys?.length > 0);
        setSelectedProjectId((current) => current || (pList[0]?.id ?? ''));
        setLoading(false);
    }

    useEffect(() => {
        loadAll();
    }, []);

    // Show progress while an eval runs, also after a page reload
    const inProgress =
        running ||
        evalRuns.some((r) => r.status === 'running' && Date.now() - Date.parse(r.createdAt) < 15 * 60_000);
    useEffect(() => {
        if (!inProgress) return;
        const timer = setInterval(async () => {
            const res = await apiFetch('/api/evals').catch(() => null);
            if (res?.ok) setEvalRuns((await res.json()).evalRuns);
        }, 2000);
        return () => clearInterval(timer);
    }, [inProgress]);

    async function createDataset(e: React.FormEvent) {
        e.preventDefault();
        if (!selectedProjectId || !datasetName.trim()) return;
        const res = await apiFetch('/api/datasets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                action: 'create-dataset',
                projectId: selectedProjectId,
                name: datasetName,
            }),
        });
        if (!res.ok) return setError('Could not create the dataset. Try again.');
        setError('');
        const data = await res.json();
        if (data.dataset?.id) setSelectedDatasetId(data.dataset.id);
        await loadAll();
    }

    async function addQuestion(e: React.FormEvent) {
        e.preventDefault();
        if (!datasetId) return;
        const res = await apiFetch('/api/datasets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                action: 'add-item',
                datasetId,
                input: questionInput,
                expectedOutput,
                criteria,
            }),
        });
        if (!res.ok) return setError('Could not add the question. Fill in the question and the expected answer.');
        setError('');
        setQuestionInput('');
        setExpectedOutput('');
        setCriteria('');
        await loadAll();
    }

    async function runEval() {
        if (!selectedProjectId || !datasetId || !promptId) return;
        setRunning(true);
        setError('');
        try {
            const res = await apiFetch('/api/evals', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    projectId: selectedProjectId,
                    datasetId,
                    promptVersionId: promptId,
                }),
            });
            if (!res.ok) {
                const data = await res.json().catch(() => null);
                setError(data?.error ?? 'The eval did not finish. Try again.');
            }
            await loadAll();
        } finally {
            setRunning(false);
        }
    }

    const header = (
        <PageHeader title="Evals" description="Score a prompt version against saved questions before you ship it.">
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
    );

    if (!loading && projects.length === 0) {
        return (
            <div className="space-y-6">
                {header}
                <div className="panel px-6 py-10 text-sm text-muted">
                    Evals belong to a project. <Link href="/keys" className="text-link">Create a project</Link> first.
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {header}
            {error && <p role="alert" className="text-sm text-bad">{error}</p>}

            <div className="grid gap-5 lg:grid-cols-2">
                <section className="panel">
                    <h2 className="panel-head">Datasets</h2>
                    <div className="space-y-3 p-4">
                        <form onSubmit={createDataset} className="flex gap-2">
                            <input
                                aria-label="Dataset name"
                                value={datasetName}
                                onChange={(e) => setDatasetName(e.target.value)}
                                placeholder="Dataset name"
                                className="field min-w-0 flex-1"
                            />
                            <button className="btn-secondary">Create</button>
                        </form>
                        {projectDatasets.length === 0 && (
                            <p className="text-sm text-muted">Create a dataset to hold your test questions.</p>
                        )}
                        {projectDatasets.map((d) => (
                            <button
                                key={d.id}
                                onClick={() => setSelectedDatasetId(d.id)}
                                aria-pressed={datasetId === d.id}
                                className={`flex w-full justify-between gap-3 rounded-md border p-3 text-left text-sm ${datasetId === d.id ? 'border-brand bg-brand-soft' : 'border-line hover:bg-soft'
                                    }`}
                            >
                                <span className="font-medium">{d.name}</span>
                                <span className="text-xs text-muted">{d.items.length} {d.items.length === 1 ? 'question' : 'questions'}</span>
                            </button>
                        ))}
                    </div>
                </section>

                <section className="panel">
                    <h2 className="panel-head">Add a test question</h2>
                    <form onSubmit={addQuestion} className="space-y-3 p-4">
                        <input
                            aria-label="Question"
                            value={questionInput}
                            onChange={(e) => setQuestionInput(e.target.value)}
                            placeholder="Question"
                            className="field w-full"
                        />
                        <textarea
                            aria-label="Expected answer"
                            rows={2}
                            value={expectedOutput}
                            onChange={(e) => setExpectedOutput(e.target.value)}
                            placeholder="Expected answer"
                            className="field w-full"
                        />
                        <input
                            aria-label="Scoring rule"
                            value={criteria}
                            onChange={(e) => setCriteria(e.target.value)}
                            placeholder="Scoring rule (optional), such as: Must be under two sentences"
                            className="field w-full"
                        />
                        <button className="btn-secondary" disabled={!datasetId}>Add to selected dataset</button>
                    </form>
                </section>
            </div>

            {dataset && <DatasetPanel key={dataset.id} dataset={dataset} onChanged={loadAll} onError={setError} />}

            <section className="panel flex flex-wrap items-center gap-3 p-4">
                <h2 className="mr-1 text-sm font-semibold">Run an eval</h2>
                <select
                    aria-label="Dataset"
                    value={datasetId}
                    onChange={(e) => setSelectedDatasetId(e.target.value)}
                    className="field"
                >
                    {projectDatasets.length === 0 && <option value="">No dataset yet</option>}
                    {projectDatasets.map((d) => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                </select>
                <select
                    aria-label="Prompt version"
                    value={promptId}
                    onChange={(e) => setSelectedPromptId(e.target.value)}
                    className="field max-w-full"
                >
                    {projectPrompts.length === 0 && <option value="">No prompt yet</option>}
                    {projectPrompts.map((p) => (
                        <option key={p.id} value={p.id}>{p.name} v{p.version} ({p.model})</option>
                    ))}
                </select>
                <button onClick={runEval} disabled={running || !hasKey || !datasetId || !promptId} className="btn-primary">
                    {running ? 'Running...' : 'Run eval'}
                </button>
                {!hasKey && (
                    <p className="text-sm text-muted">
                        <Link href="/settings" className="text-link">Add your OpenAI or Gemini key</Link> to run evals.
                    </p>
                )}
            </section>

            {dataset && (
                <ComparePanel
                    key={`compare ${dataset.id}`}
                    datasetId={dataset.id}
                    refreshKey={JSON.stringify([
                        projectRuns.filter((r) => r.status === 'completed').map((r) => r.id),
                        dataset.items,
                    ])}
                />
            )}

            {projectRuns.map((run) => (
                <article key={run.id} className="panel">
                    <div className="panel-head">
                        <span>
                            {run.promptVersion.name} v{run.promptVersion.version}, {run.dataset.name}
                        </span>
                        <span className="flex items-center gap-3">
                            <span className="text-xs font-normal text-muted">{new Date(run.createdAt).toLocaleString()}</span>
                            {run.avgScore === null ? (
                                <span className={run.status === 'failed' ? 'tag-bad' : 'tag-neutral'}>
                                    {run.status === 'failed'
                                        ? 'Failed'
                                        : `Running, ${run.results.length} of ${datasets.find((d) => d.id === run.dataset.id)?.items.length ?? '?'} done`}
                                </span>
                            ) : (
                                <span className={run.avgScore >= PASS_SCORE ? 'tag-good' : 'tag-bad'}>
                                    Average {run.avgScore.toFixed(2)}
                                </span>
                            )}
                        </span>
                    </div>
                    {run.error && (
                        <p className={`break-words px-4 py-3 text-sm ${run.status === 'failed' ? 'text-bad' : 'text-muted'}`}>
                            {run.error}
                        </p>
                    )}
                    <ul className="divide-y divide-line">
                        {run.results.map((r) => (
                            <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-4 py-3 text-sm">
                                <div className="min-w-0">
                                    <p>
                                        {r.item.input}
                                        <span className={`ml-2 ${r.score >= PASS_SCORE ? 'tag-good' : 'tag-bad'}`}>
                                            {r.score >= PASS_SCORE ? 'Pass' : 'Fail'}
                                        </span>
                                    </p>
                                    <p className="mt-1 break-words text-xs text-muted">Answer: {r.output}</p>
                                    <p className="mt-1 break-words text-xs text-muted">Judge: {r.reasoning}</p>
                                </div>
                                <span className="self-center font-mono text-sm">{r.score.toFixed(2)}</span>
                            </li>
                        ))}
                    </ul>
                </article>
            ))}
        </div>
    );
}
