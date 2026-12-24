// Checks the events sent to POST /v1/traces before they are queued, so a missing or wrong
// field is reported to the sender instead of being stored as a blank or placeholder.

export type TraceEvent = { kind: 'trace' | 'observation'; data: Record<string, unknown> };

export interface EventProblem {
    index: number;
    field: string;
    message: string;
}

const MAX_ID_LENGTH = 256;
// The range ClickHouse's DateTime64 columns can store
const FIRST_YEAR = 1900;
const LAST_YEAR = 2299;
const MAX_TOKENS = 4_294_967_295;
// A date and time with a time zone, such as 2026-01-31T12:00:00.000Z or 2026-01-31T17:30:00+05:30
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;

const STEP_TYPES = ['span', 'generation', 'tool', 'retrieval'];
const STATUSES = ['ok', 'error'];

type Check = (value: unknown) => string | null;

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const id: Check = (v) =>
    typeof v !== 'string' || v.trim() === ''
        ? 'must be a non-empty string'
        : v.length > MAX_ID_LENGTH
          ? `must be at most ${MAX_ID_LENGTH} characters`
          : null;

const text: Check = (v) => (typeof v === 'string' ? null : 'must be a string');
const name: Check = (v) => (typeof v === 'string' && v.trim() !== '' ? null : 'must be a non-empty string');

const time: Check = (v) => {
    if (typeof v !== 'string' || !ISO_TIME.test(v)) {
        return 'must be an ISO 8601 date and time with a time zone, such as 2026-01-31T12:00:00.000Z';
    }
    const date = new Date(v);
    // JavaScript would quietly turn 30 February into 2 March
    const [y, month, day] = v.slice(0, 10).split('-').map(Number);
    const calendar = new Date(Date.UTC(y, month - 1, day));
    if (Number.isNaN(date.getTime()) || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
        return 'is not a real date';
    }
    const year = date.getUTCFullYear();
    return year < FIRST_YEAR || year > LAST_YEAR ? `must be between the years ${FIRST_YEAR} and ${LAST_YEAR}` : null;
};

const tokens: Check = (v) =>
    Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_TOKENS ? null : 'must be a whole number, 0 or more';

const milliseconds: Check = (v) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? null : 'must be a number, 0 or more';

const oneOf =
    (allowed: string[]): Check =>
    (v) =>
        typeof v === 'string' && allowed.includes(v) ? null : `must be one of: ${allowed.join(', ')}`;

const object: Check = (v) => (isObject(v) ? null : 'must be an object');

const stringList: Check = (v) =>
    Array.isArray(v) && v.every((t) => typeof t === 'string') ? null : 'must be a list of strings';

// Fields that must be there, and fields that may be left out (or null) but are checked when sent.
// Input and output may be anything.
const RULES: Record<TraceEvent['kind'], { required: Record<string, Check>; optional: Record<string, Check> }> = {
    trace: {
        required: { traceId: id, name, timestamp: time },
        optional: {
            userId: text,
            sessionId: text,
            metadata: object,
            tags: stringList,
            status: oneOf(STATUSES),
            totalTokens: tokens,
            latencyMs: milliseconds,
        },
    },
    observation: {
        required: { spanId: id, traceId: id, name, startTime: time, endTime: time },
        optional: {
            parentSpanId: id,
            type: oneOf(STEP_TYPES),
            model: text,
            metadata: object,
            status: oneOf(STATUSES),
            promptTokens: tokens,
            completionTokens: tokens,
            totalTokens: tokens,
            latencyMs: milliseconds,
        },
    },
};

// The problems with one event, or none
export function checkEvent(event: unknown, index: number): EventProblem[] {
    const problem = (field: string, message: string) => ({ index, field, message });
    if (!isObject(event)) return [problem('', 'must be an object with kind and data')];
    if (event.kind !== 'trace' && event.kind !== 'observation') {
        return [problem('kind', 'must be "trace" or "observation"')];
    }
    if (!isObject(event.data)) return [problem('data', 'must be an object')];

    const data = event.data;
    const rules = RULES[event.kind];
    const problems: EventProblem[] = [];
    for (const [field, check] of Object.entries(rules.required)) {
        const message = data[field] === undefined || data[field] === null ? 'is required' : check(data[field]);
        if (message) problems.push(problem(`data.${field}`, message));
    }
    for (const [field, check] of Object.entries(rules.optional)) {
        if (data[field] === undefined || data[field] === null) continue;
        const message = check(data[field]);
        if (message) problems.push(problem(`data.${field}`, message));
    }
    return problems;
}

// Checks every event. The events are queued only when all of them are valid.
export function checkEvents(events: unknown[]) {
    return events.flatMap((event, index) => checkEvent(event, index));
}

// The 400 answer: which events and fields are wrong, the first ones in full
export function describeProblems(problems: EventProblem[], shown = 20) {
    const bad = new Set(problems.map((p) => p.index)).size;
    const where = (p: EventProblem) => `events[${p.index}]${p.field ? `.${p.field}` : ''}`;
    return {
        error: `${bad} event${bad === 1 ? ' is' : 's are'} not valid, so none were accepted. First: ${where(problems[0])} ${problems[0].message}`,
        problems: problems.slice(0, shown).map((p) => ({ event: p.index, field: p.field || null, problem: `${where(p)} ${p.message}` })),
        moreProblems: Math.max(0, problems.length - shown),
    };
}
