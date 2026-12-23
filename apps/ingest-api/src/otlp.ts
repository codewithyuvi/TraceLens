// Reads OpenTelemetry trace exports (OTLP over HTTP), sent either as JSON or as
// binary protobuf. Only the parts TraceLens uses are read; the rest is skipped.

export interface OtelSpan {
    traceId: string; // 32 hex characters
    spanId: string; // 16 hex characters
    parentSpanId?: string;
    name: string;
    startNs: bigint;
    endNs: bigint;
    attributes: Record<string, unknown>;
    events: Array<{ name: string; attributes: Record<string, unknown> }>;
    status: { code: number; message: string };
    resource: Record<string, unknown>;
    scope: string;
}

export class OtlpError extends Error {}

// Nested values deeper than this are refused, so a crafted export cannot exhaust the stack
const MAX_DEPTH = 32;

// ---------- Binary protobuf ----------

type Kind = 'string' | 'bool' | 'int64' | 'double' | 'fixed64' | 'enum' | 'id' | 'bytes' | 'message';
type Field = [name: string, kind: Kind, message?: string, repeated?: boolean];

// Field numbers from opentelemetry-proto (collector/trace/v1, trace/v1, common/v1, resource/v1)
const SCHEMA: Record<string, Record<number, Field>> = {
    Request: { 1: ['resourceSpans', 'message', 'ResourceSpans', true] },
    ResourceSpans: { 1: ['resource', 'message', 'Resource'], 2: ['scopeSpans', 'message', 'ScopeSpans', true] },
    Resource: { 1: ['attributes', 'message', 'KeyValue', true] },
    ScopeSpans: { 1: ['scope', 'message', 'Scope'], 2: ['spans', 'message', 'Span', true] },
    Scope: { 1: ['name', 'string'], 2: ['version', 'string'] },
    Span: {
        1: ['traceId', 'id'],
        2: ['spanId', 'id'],
        4: ['parentSpanId', 'id'],
        5: ['name', 'string'],
        7: ['startTimeUnixNano', 'fixed64'],
        8: ['endTimeUnixNano', 'fixed64'],
        9: ['attributes', 'message', 'KeyValue', true],
        11: ['events', 'message', 'Event', true],
        15: ['status', 'message', 'Status'],
    },
    Event: { 1: ['timeUnixNano', 'fixed64'], 2: ['name', 'string'], 3: ['attributes', 'message', 'KeyValue', true] },
    Status: { 2: ['message', 'string'], 3: ['code', 'enum'] },
    KeyValue: { 1: ['key', 'string'], 2: ['value', 'message', 'AnyValue'] },
    AnyValue: {
        1: ['stringValue', 'string'],
        2: ['boolValue', 'bool'],
        3: ['intValue', 'int64'],
        4: ['doubleValue', 'double'],
        5: ['arrayValue', 'message', 'ArrayValue'],
        6: ['kvlistValue', 'message', 'KeyValueList'],
        7: ['bytesValue', 'bytes'],
    },
    ArrayValue: { 1: ['values', 'message', 'AnyValue', true] },
    KeyValueList: { 1: ['values', 'message', 'KeyValue', true] },
};

class Reader {
    pos: number;
    constructor(
        private buf: Uint8Array,
        start: number,
        readonly end: number
    ) {
        this.pos = start;
    }

    varint(): bigint {
        let result = 0n;
        for (let shift = 0n; shift < 70n; shift += 7n) {
            if (this.pos >= this.end) throw new OtlpError('Export ends in the middle of a number');
            const byte = this.buf[this.pos++];
            result |= BigInt(byte & 0x7f) << shift;
            if (byte < 0x80) return result;
        }
        throw new OtlpError('Number too long');
    }

    take(length: number) {
        if (length < 0 || this.pos + length > this.end) throw new OtlpError('Export ends early');
        const start = this.pos;
        this.pos += length;
        return start;
    }

    view(length: number) {
        const start = this.take(length);
        return new DataView(this.buf.buffer, this.buf.byteOffset + start, length);
    }
}

const utf8 = new TextDecoder();

function readMessage(buf: Uint8Array, start: number, end: number, type: string, depth: number) {
    if (depth > MAX_DEPTH) throw new OtlpError('Values nested too deeply');
    const fields = SCHEMA[type];
    const out: Record<string, unknown> = {};
    const r = new Reader(buf, start, end);

    while (r.pos < end) {
        const tag = Number(r.varint());
        const number = tag >>> 3;
        const wire = tag & 7;
        const field = fields[number];

        let value: unknown;
        if (wire === 0) {
            const v = r.varint();
            if (!field) continue;
            if (field[1] === 'bool') value = v !== 0n;
            else if (field[1] === 'int64') value = BigInt.asIntN(64, v).toString();
            else value = Number(BigInt.asIntN(32, v));
        } else if (wire === 1) {
            const v = r.view(8);
            if (!field) continue;
            value = field[1] === 'double' ? v.getFloat64(0, true) : v.getBigUint64(0, true).toString();
        } else if (wire === 5) {
            r.take(4);
            continue; // No 32-bit fields are read
        } else if (wire === 2) {
            const length = Number(r.varint());
            if (!field) {
                r.take(length);
                continue;
            }
            const at = r.take(length);
            const bytes = buf.subarray(at, at + length);
            const [, kind, message] = field;
            if (kind === 'message') value = readMessage(buf, at, at + length, message!, depth + 1);
            else if (kind === 'string') value = utf8.decode(bytes);
            else if (kind === 'id') value = Buffer.from(bytes).toString('hex');
            else value = Buffer.from(bytes).toString('base64');
        } else {
            throw new OtlpError('Unsupported protobuf field');
        }

        if (!field) continue;
        if (field[3]) ((out[field[0]] ??= []) as unknown[]).push(value);
        else out[field[0]] = value;
    }
    return out;
}

export function decodeProtobuf(body: Uint8Array) {
    return readMessage(body, 0, body.length, 'Request', 0);
}

// Answer to an export: empty when every span was taken
export function encodeProtobufResponse(rejectedSpans: number, errorMessage: string) {
    if (rejectedSpans === 0) return Buffer.alloc(0);
    const varint = (n: number) => {
        const bytes: number[] = [];
        while (n > 127) {
            bytes.push((n & 127) | 128);
            n = Math.floor(n / 128);
        }
        bytes.push(n);
        return bytes;
    };
    const message = Buffer.from(errorMessage);
    const inner = [0x08, ...varint(rejectedSpans), 0x12, ...varint(message.length), ...message];
    return Buffer.from([0x0a, ...varint(inner.length), ...inner]);
}

// ---------- Both formats: the same shape as OTLP JSON ----------

type Json = Record<string, any>;

// JSON exports should send ids as hex, but some send base64
function toHexId(value: unknown, length: number): string | undefined {
    if (typeof value !== 'string' || value === '') return undefined;
    let hex = value.toLowerCase();
    if (!/^[0-9a-f]*$/.test(hex) || hex.length !== length) {
        hex = Buffer.from(value, 'base64').toString('hex');
    }
    if (hex.length !== length || /^0+$/.test(hex)) return undefined;
    return hex;
}

function toNs(value: unknown): bigint {
    try {
        return value === undefined || value === null ? 0n : BigInt(value as string | number);
    } catch {
        return 0n;
    }
}

function anyValue(v: Json | undefined, depth: number): unknown {
    if (!v || typeof v !== 'object') return undefined;
    if (depth > MAX_DEPTH) throw new OtlpError('Values nested too deeply');
    if ('stringValue' in v) return String(v.stringValue);
    if ('boolValue' in v) return Boolean(v.boolValue);
    if ('intValue' in v) {
        const n = Number(v.intValue);
        return Number.isSafeInteger(n) ? n : String(v.intValue);
    }
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('arrayValue' in v) return ((v.arrayValue?.values ?? []) as Json[]).map((x) => anyValue(x, depth + 1));
    if ('kvlistValue' in v) return attributes(v.kvlistValue?.values, depth + 1);
    if ('bytesValue' in v) return String(v.bytesValue);
    return undefined;
}

function attributes(list: unknown, depth = 0): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (!Array.isArray(list)) return out;
    for (const kv of list as Json[]) {
        if (kv && typeof kv.key === 'string') out[kv.key] = anyValue(kv.value, depth + 1);
    }
    return out;
}

// Returns the spans that could be read, and how many could not
export function readSpans(request: Json): { spans: OtelSpan[]; rejected: number } {
    const spans: OtelSpan[] = [];
    let rejected = 0;
    if (!request || typeof request !== 'object') throw new OtlpError('Export must be an object');

    for (const rs of asArray(request.resourceSpans)) {
        const resource = attributes(rs?.resource?.attributes);
        for (const ss of asArray(rs?.scopeSpans)) {
            const scope = typeof ss?.scope?.name === 'string' ? ss.scope.name : '';
            for (const s of asArray(ss?.spans)) {
                const traceId = toHexId(s?.traceId, 32);
                const spanId = toHexId(s?.spanId, 16);
                if (!traceId || !spanId) {
                    rejected++;
                    continue;
                }
                spans.push({
                    traceId,
                    spanId,
                    parentSpanId: toHexId(s.parentSpanId, 16),
                    name: typeof s.name === 'string' && s.name ? s.name : 'unnamed',
                    startNs: toNs(s.startTimeUnixNano),
                    endNs: toNs(s.endTimeUnixNano),
                    attributes: attributes(s.attributes),
                    events: asArray(s.events).map((e) => ({
                        name: typeof e?.name === 'string' ? e.name : '',
                        attributes: attributes(e?.attributes),
                    })),
                    status: { code: statusCode(s.status?.code), message: String(s.status?.message ?? '') },
                    resource,
                    scope,
                });
            }
        }
    }
    return { spans, rejected };
}

// 2 is an error. Some JSON exporters send the name instead of the number.
function statusCode(code: unknown) {
    if (typeof code === 'string' && !/^\d+$/.test(code)) return code.endsWith('ERROR') ? 2 : code.endsWith('OK') ? 1 : 0;
    return Number(code) || 0;
}

function asArray(value: unknown): Json[] {
    return Array.isArray(value) ? value : [];
}
