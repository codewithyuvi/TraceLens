const { init } = require('./dist/index.js');

async function main() {
  if (!process.env.TRACELENS_API_KEY) {
    throw new Error('Set TRACELENS_API_KEY to a project API key first');
  }
  const client = init({
    apiKey: process.env.TRACELENS_API_KEY,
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
    model: 'claude-opus-5.5 ',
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