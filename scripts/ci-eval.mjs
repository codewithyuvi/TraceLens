// CI/CD Evaluation Gate Script
// Runs an evaluation against a Golden Dataset and fails the build if avgScore < MIN_SCORE.

const baseUrl = (process.env.TRACELENS_URL || 'http://localhost:3002').replace(/\/+$/, '');
const apiKey = process.env.TRACELENS_API_KEY;
const projectId = process.env.PROJECT_ID;
const datasetId = process.env.DATASET_ID;
const promptVersionId = process.env.PROMPT_VERSION_ID;
const minScore = Number(process.env.MIN_SCORE || 0.7);
const commitSha = process.env.GITHUB_SHA || 'local';

if (!apiKey || !projectId || !datasetId || !promptVersionId) {
  console.error('Missing required env vars: TRACELENS_API_KEY, PROJECT_ID, DATASET_ID, PROMPT_VERSION_ID');
  process.exit(1);
}

async function main() {
  console.log(`[ci-eval] Running eval at ${baseUrl} (minScore=${minScore}, sha=${commitSha})...`);

  const res = await fetch(`${baseUrl}/api/evals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({ projectId, datasetId, promptVersionId, commitSha }),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error(`[ci-eval] API error (${res.status}): ${errText}`);
    process.exit(1);
  }

  const { evalRun } = await res.json();
  const avgScore = Number(evalRun.avgScore ?? 0);

  console.log(`\n[ci-eval] Prompt: ${evalRun.promptVersion?.name} v${evalRun.promptVersion?.version}`);
  console.log(`[ci-eval] Dataset: ${evalRun.dataset?.name}`);
  for (const r of evalRun.results || []) {
    console.log(`  - Q: "${r.item?.input}" => score=${r.score} (${r.reasoning})`);
  }
  console.log(`\n[ci-eval] Average Score: ${avgScore} (Threshold: ${minScore})`);

  if (avgScore < minScore) {
    console.error(`[ci-eval] FAILED: Quality dropped below threshold (${avgScore} < ${minScore})`);
    process.exit(1);
  }

  console.log('[ci-eval] PASSED: Quality meets threshold.');
}

main().catch((err) => {
  console.error('[ci-eval] Unexpected error:', err);
  process.exit(1);
});
