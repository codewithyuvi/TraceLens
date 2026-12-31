import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClickHouseError } from '@clickhouse/client';
import { processBatch, REQUEST_ID_HEADER, requestIdOf, requestIdsOf, type DeadLetter, type IncomingMessage } from './batch';
import type { ObservationRow, TraceRow } from './clickhouse';

let offset = 0;
function message(value: unknown): IncomingMessage {
    return {
        key: null,
        value: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)),
        offset: String(offset++),
        timestamp: String(Date.UTC(2026, 0, 1)),
    };
}
const trace = (traceId: string) => message({ projectId: 'p1', kind: 'trace', data: { traceId, name: 't' } });
const step = (spanId: string) =>
    message({ projectId: 'p1', kind: 'observation', data: { spanId, traceId: 't1', type: 'generation' } });

const badData = () => new ClickHouseError({ message: 'Cannot parse DateTime', code: '41', type: 'CANNOT_PARSE_DATETIME' });
const unreachable = () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });

// A stand-in for ClickHouse and the dead-letter topic that records what reached them
function fakes(opts: { refuse?: (row: TraceRow) => boolean; down?: boolean; downTries?: number } = {}) {
    const saved = { traces: [] as TraceRow[], observations: [] as ObservationRow[] };
    const dead: DeadLetter[] = [];
    let tries = 0;
    const waits: number[] = [];
    return {
        saved,
        dead,
        waits,
        tries: () => tries,
        deps: {
            insertTraces: async (rows: TraceRow[]) => {
                tries++;
                if (opts.down || (opts.downTries !== undefined && tries <= opts.downTries)) throw unreachable();
                if (opts.refuse && rows.some(opts.refuse)) throw badData();
                saved.traces.push(...rows);
            },
            insertObservations: async (rows: ObservationRow[]) => {
                saved.observations.push(...rows);
            },
            deadLetter: async (letters: DeadLetter[]) => {
                dead.push(...letters);
            },
            sleep: async (ms: number) => {
                waits.push(ms);
            },
        },
    };
}

test('a good batch is saved and nothing is dead-lettered', async () => {
    const f = fakes();
    const result = await processBatch([trace('a'), step('s1'), trace('b')], f.deps);
    assert.deepEqual(result, { traces: 2, observations: 1, dead: 0 });
    assert.deepEqual(
        f.saved.traces.map((t) => t.trace_id),
        ['a', 'b']
    );
    assert.equal(f.dead.length, 0);
});

test('events that cannot be read go to the dead-letter topic and the rest are saved', async () => {
    const f = fakes();
    const notJson = message('{not json');
    const noProject = message({ kind: 'trace', data: { traceId: 'x' } });
    const unknownKind = message({ projectId: 'p1', kind: 'span', data: {} });
    const badDate = message({ projectId: 'p1', kind: 'trace', data: { traceId: 'y', timestamp: 'yesterday' } });
    const empty: IncomingMessage = { key: null, value: null, offset: '99', timestamp: '0' };

    const result = await processBatch([trace('a'), notJson, noProject, unknownKind, badDate, empty, step('s1')], f.deps);

    assert.deepEqual(result, { traces: 1, observations: 1, dead: 5 });
    assert.deepEqual(
        f.dead.map((d) => d.message),
        [notJson, noProject, unknownKind, badDate, empty]
    );
    assert.ok(f.dead.every((d) => d.stage === 'read'));
    assert.match(f.dead[1].error, /projectId/);
    assert.match(f.dead[2].error, /Unknown kind/);
    assert.match(f.dead[3].error, /Not a date/);
});

test('rows ClickHouse refuses are found and dead-lettered while the others are saved', async () => {
    const f = fakes({ refuse: (row) => row.trace_id.startsWith('bad') });
    const batch = ['a', 'b', 'bad1', 'c', 'd', 'e', 'bad2', 'f'].map(trace);

    const result = await processBatch(batch, f.deps);

    assert.deepEqual(result, { traces: 6, observations: 0, dead: 2 });
    assert.deepEqual(f.saved.traces.map((t) => t.trace_id).sort(), ['a', 'b', 'c', 'd', 'e', 'f']);
    assert.deepEqual(
        f.dead.map((d) => d.message),
        [batch[2], batch[6]]
    );
    assert.ok(f.dead.every((d) => d.stage === 'save' && /Cannot parse DateTime/.test(d.error)));
    // Refused data is not retried, so there is no waiting
    assert.deepEqual(f.waits, []);
});

test('when ClickHouse cannot be reached, the batch is tried 3 times, then dead-lettered so the queue moves on', async () => {
    const f = fakes({ down: true });
    const batch = [trace('a'), trace('b')];

    const result = await processBatch(batch, f.deps);

    assert.deepEqual(result, { traces: 0, observations: 0, dead: 2 });
    assert.equal(f.tries(), 3);
    assert.deepEqual(f.waits, [1000, 2000]);
    assert.deepEqual(
        f.dead.map((d) => d.message),
        batch
    );
    assert.ok(f.dead.every((d) => d.stage === 'save' && /ECONNREFUSED/.test(d.error)));
});

test('a short outage is ridden out by trying again', async () => {
    const f = fakes({ downTries: 2 });
    const result = await processBatch([trace('a')], f.deps);
    assert.deepEqual(result, { traces: 1, observations: 0, dead: 0 });
    assert.equal(f.tries(), 3);
});

test('if the dead-letter topic cannot be reached, the batch fails so Kafka delivers it again', async () => {
    const f = fakes();
    const deps = {
        ...f.deps,
        deadLetter: async () => {
            throw new Error('Kafka is down');
        },
    };
    await assert.rejects(processBatch([message('{not json')], deps), /Kafka is down/);
});

test('the requests behind a batch are read from each message, each once', () => {
    const withId = (id?: string, asBuffer = true): IncomingMessage => ({
        key: null,
        value: null,
        offset: '0',
        timestamp: '0',
        headers: id ? { [REQUEST_ID_HEADER]: asBuffer ? Buffer.from(id) : id } : undefined,
    });
    assert.equal(requestIdOf(withId('req-1234567')), 'req-1234567');
    assert.equal(requestIdOf(withId()), undefined);
    // Events sent before request ids existed have none
    assert.deepEqual(requestIdsOf([withId('req-a'), withId(), withId('req-b', false), withId('req-a')]), ['req-a', 'req-b']);
});
