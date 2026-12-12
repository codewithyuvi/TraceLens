const { init } = require('./dist/index.js');

// Mock fetch so we can inspect the payload without needing the Ingest API yet
globalThis.fetch = async (url, opts) => {
  console.log('URL:', url);
  console.log('Headers:', opts.headers);
  console.log('Body:', JSON.stringify(JSON.parse(opts.body), null, 2));
  return { ok: true, status: 202 };
};

async function main() {
  const client = init({
    apiKey: 'tl_74ab8f9e7d6e2ae216d4214aa58b17a8',
    endpoint: 'http://localhost:4000',
  });

  const trace = client.trace({
    name: 'rag-chat',
    userId: 'u1',
    input: 'What is Kafka?',
  });

  const span = trace.span({
    name: 'vector-search',
    type: 'retrieval',
    input: 'Kafka',
  });
  span.end({ output: ['doc1', 'doc2'] });

  const gen = trace.generation({
    name: 'gpt-answer',
    model: 'gpt-4o-mini',
    input: 'Summarize',
  });
  gen.end({
    output: 'Kafka is an event streaming platform.',
    usage: { promptTokens: 12, completionTokens: 8 },
  });

  trace.end({ output: 'Kafka is an event streaming platform.' });

  await client.shutdown();
}

main();