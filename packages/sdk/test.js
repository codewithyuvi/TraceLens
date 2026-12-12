const { init } = require('./dist/index.js');

async function main() {
  const client = init({
    apiKey: 'tl_4dbc6789e715399a08ef74058d90c968',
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