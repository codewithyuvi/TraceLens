// ClickHouse returns UTC times without a zone marker
export const parseUtc = (value: string) => new Date(value.replace(' ', 'T') + 'Z');

// Shows stored JSON indented and leaves plain text alone
export function prettyText(value: string) {
    try {
        const parsed: unknown = JSON.parse(value);
        return typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2);
    } catch {
        return value;
    }
}
