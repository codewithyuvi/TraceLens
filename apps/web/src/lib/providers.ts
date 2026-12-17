// The AI providers evals can use. Both accept the same OpenAI-style requests.
export const PROVIDERS = {
    openai: {
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        judgeModel: 'gpt-4o-mini',
        models: /^(gpt|chatgpt|o\d|ft:)/i,
        getKeyUrl: 'https://platform.openai.com/api-keys',
        note: 'Paid. OpenAI charges your account for each eval.',
    },
    gemini: {
        name: 'Gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        judgeModel: 'gemini-3.5-flash-lite',
        models: /^(gemini|gemma)/i,
        getKeyUrl: 'https://aistudio.google.com/apikey',
        note: 'Has a free tier. gemini-3.5-flash-lite is the fastest model to try. Google can use what you send on the free tier to improve its products.',
    },
} as const;

export type ProviderId = keyof typeof PROVIDERS;

export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

export function isProviderId(value: unknown): value is ProviderId {
    return PROVIDER_IDS.includes(value as ProviderId);
}

// "google/gemini-3.8-flash" -> { provider: 'gemini', model: 'gemini-3.8-flash' }
export function findProvider(name: string): { provider: ProviderId; model: string } | null {
    const model = name.trim().replace(/^(openai|google|models)\//i, '');
    const provider = PROVIDER_IDS.find((id) => PROVIDERS[id].models.test(model));
    return provider ? { provider, model } : null;
}
