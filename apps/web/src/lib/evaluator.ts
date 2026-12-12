import { prisma } from '@llm-obs/db';

interface JudgeOutput {
    score: number;
    reasoning: string;
}

// Generate an answer using OpenAI if OPENAI_API_KEY is set, otherwise use a local fallback
async function generateAnswer(
    template: string,
    model: string,
    input: string
): Promise<{ output: string; latencyMs: number }> {
    const start = Date.now();
    const apiKey = process.env.OPENAI_API_KEY;

    if (apiKey) {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
                model,
                messages: [
                    { role: 'system', content: template },
                    { role: 'user', content: input },
                ],
            }),
        });

        if (res.ok) {
            const json = (await res.json()) as {
                choices: Array<{ message: { content: string } }>;
            };
            return {
                output: json.choices[0]?.message?.content ?? '',
                latencyMs: Date.now() - start,
            };
        }
    }

    // Local simulation fallback when no OPENAI_API_KEY is configured
    const output = `[Simulated ${model}] (${template.slice(0, 40)}...) Answer for: "${input}"`;
    return { output, latencyMs: Date.now() - start };
}

// Score the generated output against expectedOutput using LLM-as-Judge (or keyword overlap fallback)
async function judgeAnswer(
    input: string,
    expectedOutput: string,
    actualOutput: string,
    criteria?: string | null
): Promise<JudgeOutput> {
    const apiKey = process.env.OPENAI_API_KEY;

    if (apiKey) {
        const judgePrompt = `You are an impartial LLM-as-a-judge.
Question: ${input}
Expected Answer: ${expectedOutput}
Actual Answer: ${actualOutput}
Criteria: ${criteria || 'Accuracy and completeness'}

Respond ONLY with valid JSON: {"score": <number between 0 and 1>, "reasoning": "<short explanation>"}`;

        const res = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
                model: 'gpt-4o-mini',
                messages: [{ role: 'user', content: judgePrompt }],
                response_format: { type: 'json_object' },
            }),
        });

        if (res.ok) {
            const json = (await res.json()) as {
                choices: Array<{ message: { content: string } }>;
            };
            try {
                const parsed = JSON.parse(json.choices[0].message.content) as JudgeOutput;
                return {
                    score: Math.max(0, Math.min(1, Number(parsed.score) || 0)),
                    reasoning: String(parsed.reasoning || ''),
                };
            } catch {
                // Fall through to deterministic scorer if JSON parse fails
            }
        }
    }

    // Deterministic fallback scorer based on token overlap
    const expectedWords = new Set(expectedOutput.toLowerCase().split(/\W+/).filter(Boolean));
    const actualWords = new Set(actualOutput.toLowerCase().split(/\W+/).filter(Boolean));
    let matches = 0;
    for (const w of expectedWords) {
        if (actualWords.has(w)) matches++;
    }
    const ratio = expectedWords.size > 0 ? matches / expectedWords.size : 0;
    const score = Number(Math.min(1, Math.max(0.2, ratio)).toFixed(2));
    return {
        score,
        reasoning: `Simulated judge (no OPENAI_API_KEY): ${matches}/${expectedWords.size} expected keywords matched.`,
    };
}

// Run an evaluation for a given PromptVersion against a GoldenDataset
export async function runEvaluation(opts: {
    projectId: string;
    datasetId: string;
    promptVersionId: string;
    commitSha?: string;
}) {
    const promptVersion = await prisma.promptVersion.findUniqueOrThrow({
        where: { id: opts.promptVersionId },
    });
    const dataset = await prisma.goldenDataset.findUniqueOrThrow({
        where: { id: opts.datasetId },
        include: { items: true },
    });

    const evalRun = await prisma.evalRun.create({
        data: {
            projectId: opts.projectId,
            datasetId: opts.datasetId,
            promptVersionId: opts.promptVersionId,
            status: 'running',
            commitSha: opts.commitSha,
        },
    });

    try {
        let totalScore = 0;

        for (const item of dataset.items) {
            const { output, latencyMs } = await generateAnswer(
                promptVersion.template,
                promptVersion.model,
                item.input
            );
            const judgment = await judgeAnswer(
                item.input,
                item.expectedOutput,
                output,
                item.criteria
            );

            totalScore += judgment.score;

            await prisma.evalResult.create({
                data: {
                    evalRunId: evalRun.id,
                    itemId: item.id,
                    output,
                    score: judgment.score,
                    reasoning: judgment.reasoning,
                    latencyMs,
                },
            });
        }

        const avgScore =
            dataset.items.length > 0
                ? Number((totalScore / dataset.items.length).toFixed(3))
                : 0;

        return await prisma.evalRun.update({
            where: { id: evalRun.id },
            data: {
                status: 'completed',
                avgScore,
                completedAt: new Date(),
            },
            include: {
                promptVersion: true,
                dataset: true,
                results: { include: { item: true } },
            },
        });
    } catch (err) {
        await prisma.evalRun.update({
            where: { id: evalRun.id },
            data: { status: 'failed' },
        });
        throw err;
    }
}

