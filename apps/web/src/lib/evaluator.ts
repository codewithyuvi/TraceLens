import { prisma } from '@llm-obs/db';
import { getProviderKey } from './provider-keys';
import { findProvider, PROVIDERS, type ProviderId } from './providers';
import { log } from '@/lib/log';

// A problem the user can fix. Its message is shown to them.
export class EvalError extends Error {}

interface Judgment {
    score: number;
    reasoning: string;
}

interface ChatBody {
    model: string;
    messages: { role: 'system' | 'user'; content: string }[];
    response_format?: object;
}

const TRIES = 3;
const TIMEOUT_MS = 60_000;

// Send one chat request to the provider and return the text of the answer.
// Tries again when the provider is slow or busy, and reports that through onWait.
async function chat(
    provider: ProviderId,
    apiKey: string,
    body: ChatBody,
    onWait: (note: string | null) => Promise<unknown>
): Promise<string> {
    const { name, baseUrl } = PROVIDERS[provider];

    for (let attempt = 1; ; attempt++) {
        let problem: string;
        let waitMs = attempt * 2000;
        try {
            const res = await fetch(`${baseUrl}/chat/completions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            const text = await res.text();
            let json;
            try {
                json = JSON.parse(text);
            } catch {
                json = null;
            }
            if (res.ok && json) {
                if (attempt > 1) await onWait(null);
                return json.choices?.[0]?.message?.content ?? '';
            }

            // Gemini puts the error in a list
            const error = (Array.isArray(json) ? json[0] : json)?.error;
            const message = String(error?.message ?? `error ${res.status}`).slice(0, 300);
            if (res.status === 401 || /api key not valid|valid api key/i.test(message)) {
                throw new EvalError(`${name} did not accept your API key. Check it in Settings.`);
            }
            problem = `${name} returned an error for ${body.model}: ${message}`;
            const limited = res.status === 429 && error?.code !== 'insufficient_quota';
            if (!limited && res.status < 500) throw new EvalError(problem);
            // Free tiers allow few requests per minute, so wait for the next minute
            if (limited) waitMs = attempt === 1 ? 20_000 : 45_000;
        } catch (err) {
            if (err instanceof EvalError) throw err;
            problem =
                err instanceof Error && err.name === 'TimeoutError'
                    ? `${name} did not answer within ${TIMEOUT_MS / 1000} seconds.`
                    : `Could not reach ${name}.`;
        }

        if (attempt === TRIES) throw new EvalError(`${problem} Stopped after ${TRIES} tries.`);
        await onWait(`${problem} Trying again in ${waitMs / 1000} seconds (try ${attempt + 1} of ${TRIES}).`);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
}

// Ask a second model to score the answer against the expected one
async function judgeAnswer(
    provider: ProviderId,
    ask: (body: ChatBody) => Promise<string>,
    item: { input: string; expectedOutput: string; criteria: string | null },
    actualOutput: string
): Promise<Judgment> {
    const reply = await ask({
        model: PROVIDERS[provider].judgeModel,
        messages: [
            {
                role: 'user',
                content: `You are an impartial LLM-as-a-judge. Score how accurate and complete the actual answer is, compared with the expected answer.
Question: ${item.input}
Expected Answer: ${item.expectedOutput}
Actual Answer: ${actualOutput}
${item.criteria ? `Rule for the actual answer: ${item.criteria}\nAn answer that breaks this rule scores 0.5 or less, even if it is accurate. Say in the reasoning whether it follows the rule.\n` : ''}
Respond ONLY with valid JSON: {"score": <number between 0 and 1>, "reasoning": "<short explanation>"}`,
            },
        ],
        // Gemini does not document this option; it follows the instruction above
        ...(provider === 'openai' ? { response_format: { type: 'json_object' } } : {}),
    });

    try {
        // The JSON can be wrapped in a ```json block
        const parsed = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1));
        const score = Number(parsed.score ?? NaN);
        if (Number.isNaN(score)) throw new Error('No score');
        return { score: Math.max(0, Math.min(1, score)), reasoning: String(parsed.reasoning ?? '') };
    } catch {
        throw new EvalError('The judge did not return a score. Run the eval again.');
    }
}

// Run a prompt version against a dataset, with the API key of the project's owner
export async function runEvaluation(opts: {
    projectId: string;
    datasetId: string;
    promptVersionId: string;
    commitSha?: string;
}) {
    const prompt = await prisma.promptVersion.findUniqueOrThrow({
        where: { id: opts.promptVersionId },
        include: { project: { select: { userId: true } } },
    });
    const items = await prisma.goldenDatasetItem.findMany({
        where: { datasetId: opts.datasetId },
        orderBy: { createdAt: 'asc' },
    });
    if (items.length === 0) throw new EvalError('Add a question to this dataset first.');

    const found = findProvider(prompt.model);
    if (!found) throw new EvalError(`Evals work with OpenAI and Gemini models. "${prompt.model}" is neither.`);
    const { provider, model } = found;
    const { userId } = prompt.project;
    let apiKey: string | null = null;
    try {
        apiKey = userId ? await getProviderKey(userId, provider) : null;
    } catch (err) {
        // Saved with an ENCRYPTION_KEY this server no longer has (see docs/passwords.md)
        await log.error('Could not read a saved provider key', { err });
        throw new EvalError(`Your saved ${PROVIDERS[provider].name} key can't be read anymore. Save it again in Settings.`);
    }
    if (!apiKey) {
        throw new EvalError(`Add your ${PROVIDERS[provider].name} key in Settings to run evals with ${model}.`);
    }

    const evalRun = await prisma.evalRun.create({ data: { ...opts, status: 'running' } });

    // While a run waits, "error" says what for
    const ask = (body: ChatBody) =>
        chat(provider, apiKey, body, (error) =>
            prisma.evalRun.updateMany({ where: { id: evalRun.id }, data: { error } })
        );

    try {
        let totalScore = 0;

        for (const item of items) {
            const start = Date.now();
            const output = await ask({
                model,
                messages: [
                    { role: 'system', content: prompt.template },
                    { role: 'user', content: item.input },
                ],
            });
            const latencyMs = Date.now() - start;
            const judgment = await judgeAnswer(provider, ask, item, output);
            totalScore += judgment.score;

            await prisma.evalResult.create({
                data: { evalRunId: evalRun.id, itemId: item.id, output, latencyMs, ...judgment },
            });
        }

        return await prisma.evalRun.update({
            where: { id: evalRun.id },
            data: {
                status: 'completed',
                avgScore: Number((totalScore / items.length).toFixed(3)),
                completedAt: new Date(),
            },
            include: {
                promptVersion: true,
                dataset: true,
                results: { include: { item: true } },
            },
        });
    } catch (cause) {
        // P2003: the question a result belongs to no longer exists
        const err =
            (cause as { code?: string }).code === 'P2003'
                ? new EvalError('A question was deleted while this eval was running. Run it again.')
                : cause;
        // updateMany does not fail if the run was deleted in the meantime
        await prisma.evalRun.updateMany({
            where: { id: evalRun.id },
            data: {
                status: 'failed',
                error: err instanceof EvalError ? err.message : 'Something went wrong on the server.',
            },
        });
        throw err;
    }
}
