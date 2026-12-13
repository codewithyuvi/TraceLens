'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';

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
    status: string;
    avgScore: number | null;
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
    const [running, setRunning] = useState(false);

    // A dataset and a prompt can only be evaluated within their own project
    const projectDatasets = datasets.filter((d) => d.projectId === selectedProjectId);
    const projectPrompts = prompts.filter((p) => p.projectId === selectedProjectId);
    const datasetId = projectDatasets.some((d) => d.id === selectedDatasetId)
        ? selectedDatasetId
        : (projectDatasets[0]?.id ?? '');
    const promptId = projectPrompts.some((p) => p.id === selectedPromptId)
        ? selectedPromptId
        : (projectPrompts[0]?.id ?? '');

    async function loadAll() {
        const [pRes, prRes, dRes, eRes] = await Promise.all([
            apiFetch('/api/projects').then((r) => r.json()),
            apiFetch('/api/prompts').then((r) => r.json()),
            apiFetch('/api/datasets').then((r) => r.json()),
            apiFetch('/api/evals').then((r) => r.json()),
        ]);

        const pList: Project[] = pRes.projects || [];
        const prList: PromptVersion[] = prRes.prompts || [];
        const dList: GoldenDataset[] = dRes.datasets || [];

        setProjects(pList);
        setPrompts(prList);
        setDatasets(dList);
        setEvalRuns(eRes.evalRuns || []);

        if (pList.length > 0 && !selectedProjectId) setSelectedProjectId(pList[0].id);
        if (dList.length > 0 && !selectedDatasetId) setSelectedDatasetId(dList[0].id);
        if (prList.length > 0 && !selectedPromptId) setSelectedPromptId(prList[0].id);
    }

    useEffect(() => {
        loadAll();
    }, []);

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
        const data = await res.json();
        if (data.dataset?.id) setSelectedDatasetId(data.dataset.id);
        await loadAll();
    }

    async function addQuestion(e: React.FormEvent) {
        e.preventDefault();
        if (!datasetId) return;
        await apiFetch('/api/datasets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                action: 'add-item',
                datasetId,
                input: questionInput,
                expectedOutput,
            }),
        });
        setQuestionInput('');
        setExpectedOutput('');
        await loadAll();
    }

    async function triggerEval() {
        if (!selectedProjectId || !datasetId || !promptId) return;
        setRunning(true);
        try {
            await apiFetch('/api/evals', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    projectId: selectedProjectId,
                    datasetId,
                    promptVersionId: promptId,
                }),
            });
            await loadAll();
        } finally {
            setRunning(false);
        }
    }

    return (
        <div className="space-y-8">
            <div>
                <h1 className="text-2xl font-semibold">Golden Datasets &amp; LLM-as-Judge Evals</h1>
                <p className="text-sm text-zinc-400">
                    Save golden test questions and score prompt versions automatically before shipping.
                </p>
            </div>

            {/* 1. Create Golden Dataset & Add Questions */}
            <div className="grid gap-6 md:grid-cols-2">
                <section className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-5">
                    <h2 className="text-lg font-medium">1. Golden Datasets</h2>
                    <form onSubmit={createDataset} className="mt-3 flex gap-2">
                        <select
                            value={selectedProjectId}
                            onChange={(e) => setSelectedProjectId(e.target.value)}
                            className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-sm"
                        >
                            {projects.map((p) => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                            ))}
                        </select>
                        <input
                            value={datasetName}
                            onChange={(e) => setDatasetName(e.target.value)}
                            placeholder="Dataset name..."
                            className="flex-1 rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm"
                        />
                        <button className="rounded bg-sky-500 px-3 py-1.5 text-sm font-medium text-zinc-950">
                            Create
                        </button>
                    </form>

                    <div className="mt-4 space-y-2">
                        {projectDatasets.map((d) => (
                            <div
                                key={d.id}
                                onClick={() => setSelectedDatasetId(d.id)}
                                className={`cursor-pointer rounded border p-3 text-sm ${datasetId === d.id
                                        ? 'border-sky-500 bg-sky-500/10'
                                        : 'border-zinc-800 bg-zinc-950'
                                    }`}
                            >
                                <div className="flex justify-between font-medium">
                                    <span>{d.name}</span>
                                    <span className="text-xs text-zinc-400">{d.items.length} questions</span>
                                </div>
                            </div>
                        ))}
                    </div>
                </section>

                <section className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-5">
                    <h2 className="text-lg font-medium">2. Add Test Question</h2>
                    <form onSubmit={addQuestion} className="mt-3 space-y-3">
                        <input
                            value={questionInput}
                            onChange={(e) => setQuestionInput(e.target.value)}
                            placeholder="Question / Input..."
                            className="w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm"
                        />
                        <textarea
                            rows={2}
                            value={expectedOutput}
                            onChange={(e) => setExpectedOutput(e.target.value)}
                            placeholder="Expected ideal answer..."
                            className="w-full rounded border border-zinc-700 bg-zinc-950 p-2 text-sm"
                        />
                        <button className="rounded bg-sky-500 px-4 py-1.5 text-sm font-medium text-zinc-950">
                            Add to Selected Dataset
                        </button>
                    </form>
                </section>
            </div>

            {/* 2. Run Evaluation */}
            <section className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-5">
                <h2 className="text-lg font-medium">3. Run LLM-as-Judge Evaluation</h2>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                    <select
                        value={datasetId}
                        onChange={(e) => setSelectedDatasetId(e.target.value)}
                        className="rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm"
                    >
                        {projectDatasets.map((d) => (
                            <option key={d.id} value={d.id}>Dataset: {d.name}</option>
                        ))}
                    </select>

                    <select
                        value={promptId}
                        onChange={(e) => setSelectedPromptId(e.target.value)}
                        className="rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm"
                    >
                        {projectPrompts.map((p) => (
                            <option key={p.id} value={p.id}>
                                Prompt: {p.name} v{p.version} ({p.model})
                            </option>
                        ))}
                    </select>

                    <button
                        onClick={triggerEval}
                        disabled={running || !datasetId || !promptId}
                        className="rounded bg-emerald-500 px-4 py-1.5 text-sm font-medium text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
                    >
                        {running ? 'Running Eval...' : 'Run Eval'}
                    </button>
                </div>
            </section>

            {/* 3. Eval Runs History */}
            <section className="space-y-3">
                <h2 className="text-lg font-medium">Recent Eval Runs</h2>
                {evalRuns.map((run) => (
                    <div key={run.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-medium">
                                {run.promptVersion.name}{' '}
                                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-sky-400">
                                    v{run.promptVersion.version}
                                </span>{' '}
                                on <span className="text-zinc-300">{run.dataset.name}</span>
                            </div>
                            <div className="flex items-center gap-3 text-sm">
                                <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-400">
                                    Avg Score: {run.avgScore ?? '—'}
                                </span>
                                <span className="text-xs text-zinc-400">
                                    {new Date(run.createdAt).toLocaleString()}
                                </span>
                            </div>
                        </div>

                        <div className="mt-3 space-y-2">
                            {run.results.map((r) => (
                                <div key={r.id} className="rounded border border-zinc-800 bg-zinc-950 p-3 text-xs">
                                    <div className="flex justify-between font-medium text-zinc-200">
                                        <span>Q: {r.item.input}</span>
                                        <span className="text-sky-400">Score: {r.score}</span>
                                    </div>
                                    <p className="mt-1 text-zinc-400">Output: {r.output}</p>
                                    <p className="mt-1 text-emerald-400/90">Judge: {r.reasoning}</p>
                                </div>
                            ))}
                        </div>
                    </div>
                ))}
            </section>
        </div>
    );
}

