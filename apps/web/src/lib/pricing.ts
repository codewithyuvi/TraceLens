import { prisma } from '@llm-obs/db';

export interface Price {
    input: number; // USD per million tokens
    output: number;
}

export interface TokenUsage {
    model: string | null;
    prompt_tokens: number;
    completion_tokens: number;
    unsplit_tokens: number; // From steps that gave only a total, so their price is unknown
}

export interface Cost {
    cost: number; // USD, an estimate
    unpriced: boolean; // Some of the tokens have no known price and are not in `cost`
}

// Standard API prices, read on 17 December 2026 from developers.openai.com, platform.claude.com
// and ai.google.dev. Extra rates for long prompts and discounts for cached input are left out.
// [input, output]
const BUILT_IN: Record<string, [number, number]> = {
    'gpt-6.3-astra': [8, 40],
    'gpt-6.2-astra': [8, 40],
    'gpt-6.2-sol': [2, 10],
    'gpt-6.1-sol': [2, 10],
    'gpt-6.1-terra': [1, 5],
    'gpt-6-astra': [10, 50],
    'gpt-6-sol': [2, 10],
    'gpt-6-luna': [0.1, 0.5],
    'gpt-5.6-sol': [5, 30],
    'gpt-5.6-terra': [2, 12],
    'gpt-5.6-luna': [0.2, 1.2],
    'gpt-5.5': [5, 30],
    'gpt-5.5-pro': [30, 180],
    'gpt-5.4': [2.5, 15],
    'gpt-5.4-pro': [30, 180],
    'gpt-5.4-mini': [0.75, 4.5],
    'gpt-5.4-nano': [0.2, 1.25],
    'gpt-5.2': [1.75, 14],
    'gpt-5.2-pro': [21, 168],
    'gpt-5.1': [1.25, 10],
    'gpt-4.1': [2, 8],
    'gpt-4.1-mini': [0.4, 1.6],
    'gpt-4o': [2.5, 10],
    'gpt-4o-mini': [0.15, 0.6],
    'claude-fable-5-2': [8, 40],
    'claude-fable-5-1': [10, 50],
    'claude-fable-5': [10, 50],
    'claude-opus-5-5': [4, 20],
    'claude-opus-5': [5, 25],
    'claude-opus-4-8': [5, 25],
    'claude-opus-4-7': [5, 25],
    'claude-opus-4-6': [5, 25],
    'claude-opus-4-5': [5, 25],
    'claude-opus-4-1': [15, 75],
    'claude-sonnet-5-5': [2, 10],
    'claude-sonnet-5': [2, 10],
    'claude-sonnet-4-6': [3, 15],
    'claude-sonnet-4-5': [3, 15],
    'claude-haiku-5-5': [0.1, 0.5],
    'claude-haiku-4-5': [1, 5],
    'gemini-4-carbon': [4, 20],
    'gemini-4-neon': [3, 15],
    'gemini-4-hydrogen': [1.5, 7.5],
    'gemini-3.8-flash': [0.75, 3.75],
    'gemini-3.6-flash': [0.75, 3.75],
    'gemini-3.5-flash-lite': [0.3, 2.5],
    'gemini-3.1-pro-preview': [2, 12],
    'gemini-3.1-flash-lite': [0.25, 1.5],
};

// Google announced these from 1 January 2027
if (Date.now() >= Date.UTC(2027, 0, 1)) {
    BUILT_IN['gemini-3.8-flash'] = BUILT_IN['gemini-3.6-flash'] = [1.5, 7.5];
}

// Providers answer with dated names, and gateways add a prefix:
// "openai/gpt-4o-mini-2024-07-18" is the same model as "gpt-4o-mini"
export const modelKey = (model: string) =>
    model.trim().toLowerCase().replace(/^.*\//, '').replace(/[-@](\d{4}-\d{2}-\d{2}|\d{8})$/, '');

// Built-in prices, with the ones this user set on top
export async function getPrices(userId: string) {
    const prices = new Map<string, Price & { custom: boolean }>();
    for (const [model, [input, output]] of Object.entries(BUILT_IN)) {
        prices.set(model, { input, output, custom: false });
    }
    for (const { model, input, output } of await prisma.modelPrice.findMany({ where: { userId } })) {
        prices.set(model, { input, output, custom: true });
    }
    return prices;
}

// Adds up the cost, or returns null when no tokens were recorded
export function costOf(usage: TokenUsage[], prices: Map<string, Price>): Cost | null {
    let used = false;
    const total: Cost = { cost: 0, unpriced: false };
    for (const u of usage) {
        const split = u.prompt_tokens + u.completion_tokens;
        if (split + u.unsplit_tokens === 0) continue;
        used = true;

        const price = u.model ? prices.get(modelKey(u.model)) : undefined;
        if (price) total.cost += (u.prompt_tokens * price.input + u.completion_tokens * price.output) / 1e6;
        if (u.unsplit_tokens > 0 || (split > 0 && !price)) total.unpriced = true;
    }
    return used ? total : null;
}
