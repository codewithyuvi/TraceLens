// Removes common secrets and personal data before traces are queued or stored.
// It works on recognisable patterns, so it reduces exposure but cannot catch everything.

// Every repetition is bounded: an unbounded one would let a crafted 2 MB input hang the server
const PATTERNS: Array<[RegExp, string]> = [
    [
        /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g,
        '[REDACTED_PRIVATE_KEY]',
    ],
    [/\beyJ[\w-]{5,4096}\.[\w-]{5,4096}\.[\w-]{5,4096}/g, '[REDACTED_TOKEN]'],
    [/\bBearer\s{1,5}[\w.~+/=-]{16,4096}/gi, 'Bearer [REDACTED_TOKEN]'],
    [
        /\b(?:sk-[\w-]{16,200}|tl_[0-9a-f]{32}|gh[pousr]_[A-Za-z0-9]{20,200}|AKIA[0-9A-Z]{16}|AIza[\w-]{35})/g,
        '[REDACTED_KEY]',
    ],
    [
        /[\w.%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g,
        '[REDACTED_EMAIL]',
    ],
];

// Card numbers start with 3 to 6, which leaves millisecond timestamps alone
const CARD = /(?<![\w.])[3-6](?:[ -]?\d){12,18}(?![\w.])/g;

// Object fields whose whole value is secret, compared without case, "-" or "_"
const SECRET_FIELDS = new Set([
    'password', 'passwd', 'secret', 'clientsecret', 'apikey', 'xapikey', 'privatekey',
    'authorization', 'cookie', 'setcookie', 'token', 'accesstoken', 'refreshtoken',
]);

const MAX_DEPTH = 100;

function passesLuhn(digits: string) {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
        let n = Number(digits[digits.length - 1 - i]);
        if (i % 2 === 1) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
        sum += n;
    }
    return sum % 10 === 0;
}

export function redactText(text: string): string {
    let result = text;
    for (const [pattern, replacement] of PATTERNS) result = result.replace(pattern, replacement);
    return result.replace(CARD, (match) =>
        passesLuhn(match.replace(/[ -]/g, '')) ? '[REDACTED_CARD]' : match
    );
}

export function redact(value: unknown, depth = 0): unknown {
    if (typeof value === 'string') return redactText(value);
    if (value === null || typeof value !== 'object') return value;
    if (depth >= MAX_DEPTH) return '[REDACTED]';
    if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));

    return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
            key,
            item !== null && SECRET_FIELDS.has(key.toLowerCase().replace(/[-_]/g, ''))
                ? '[REDACTED]'
                : redact(item, depth + 1),
        ])
    );
}

// Only free-form fields are changed; IDs, names, timings and token counts stay as sent
export function redactEvent<T extends { data?: Record<string, unknown> }>(event: T): T {
    if (!event?.data) return event;
    const data = { ...event.data };
    for (const field of ['input', 'output', 'metadata', 'tags']) {
        if (data[field] !== undefined) data[field] = redact(data[field]);
    }
    return { ...event, data };
}
