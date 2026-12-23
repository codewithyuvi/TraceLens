// Automatic tracing: every chat call made through the wrapped client is recorded.
// Uses Gemini through the OpenAI library, so a free Gemini key is enough.
const OpenAI = require('openai').default;
const { init, observeOpenAI } = require('./dist/index.js');

async function main() {
  if (!process.env.TRACELENS_API_KEY || !process.env.GEMINI_API_KEY) {
    throw new Error('Set TRACELENS_API_KEY and GEMINI_API_KEY first');
  }
  const tracelens = init({
    apiKey: process.env.TRACELENS_API_KEY,
    endpoint: 'http://localhost:4000',
  });

  const gemini = new OpenAI({
    apiKey: process.env.GEMINI_API_KEY,
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  });

  // Wrap the client once. Nothing else in the code changes.
  const ai = observeOpenAI(gemini, tracelens, { traceName: 'auto-trace-demo', userId: 'u1' });

  const answer = await ai.chat.completions.create({
    model: 'gemini-3.5-flash-lite',
    messages: [
      { role: 'system', content: 'Answer in one sentence.' },
      { role: 'user', content: 'What is Kafka?' },
    ],
  });
  console.log(answer.choices[0].message.content);

  // Sends the recorded trace before the script ends
  await tracelens.shutdown();
}

main();
