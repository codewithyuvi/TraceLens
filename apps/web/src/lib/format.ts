// ClickHouse returns UTC times without a zone marker
export const parseUtc = (value: string) => new Date(value.replace(' ', 'T') + 'Z');

// The trace list showing only one user, session or tag
export const tracesUrl = (filter: 'user' | 'session' | 'tag', value: string) =>
    `/traces?${new URLSearchParams({ [filter]: value })}`;

// Shows stored JSON indented and leaves plain text alone
export function prettyText(value: string) {
    try {
        const parsed: unknown = JSON.parse(value);
        return typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2);
    } catch {
        return value;
    }
}
