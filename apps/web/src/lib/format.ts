// ClickHouse returns UTC times without a zone marker
export const parseUtc = (value: string) => new Date(value.replace(' ', 'T') + 'Z');

// The trace list showing only one user, session or tag
export const tracesUrl = (filter: 'user' | 'session' | 'tag', value: string) =>
    `/traces?${new URLSearchParams({ [filter]: value })}`;

const usd = (value: number) =>
    value.toLocaleString('en-US', {
        style: 'currency',
        currency: 'USD',
        // Single calls often cost far less than a cent
        ...(value > 0 && value < 0.01 ? { minimumFractionDigits: 0, maximumSignificantDigits: 2 } : {}),
    });

// "+" means that part of the tokens has no known price, so the real cost is higher
export function formatCost(spend?: { cost: number; unpriced: boolean } | null) {
    if (!spend) return '–';
    if (!spend.unpriced) return usd(spend.cost);
    return spend.cost > 0 ? `${usd(spend.cost)}+` : 'Unknown';
}

// Shows stored JSON indented and leaves plain text alone
export function prettyText(value: string) {
    try {
        const parsed: unknown = JSON.parse(value);
        return typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2);
    } catch {
        return value;
    }
}
