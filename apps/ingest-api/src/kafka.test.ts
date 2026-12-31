import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Partitioners } from 'kafkajs';
import { REQUEST_ID_HEADER, toMessages } from './kafka';

const trace = (traceId: string) => ({ kind: 'trace', data: { traceId, name: 't' } });
const step = (traceId: string, spanId: string) => ({ kind: 'observation', data: { traceId, spanId, name: 's' } });

test("each message is keyed by its trace's id", () => {
    const messages = toMessages('p1', [trace('t1'), step('t1', 's1'), step('t2', 's2')]);
    assert.deepEqual(
        messages.map((m) => m.key),
        ['t1', 't1', 't2']
    );
    assert.deepEqual(JSON.parse(messages[1].value), { projectId: 'p1', kind: 'observation', data: { traceId: 't1', spanId: 's1', name: 's' } });
});

test("a trace's events all map to one partition, and traces spread over all of them", () => {
    // The partitioner the producer uses, with a topic of 6 partitions
    const partitioner = Partitioners.DefaultPartitioner();
    const partitionMetadata = Array.from({ length: 6 }, (_, partitionId) => ({ partitionId, leader: 0, partitionErrorCode: 0, replicas: [0], isr: [0] }));
    const partitionOf = (key: string) => partitioner({ topic: 'llm-traces', partitionMetadata, message: { key, value: '' } });

    const used = new Set<number>();
    for (let i = 0; i < 200; i++) {
        const traceId = `trace-${i}`;
        const events = [trace(traceId), step(traceId, 'a'), step(traceId, 'b')];
        const partitions = new Set(toMessages('p1', events).map((m) => partitionOf(m.key)));
        assert.equal(partitions.size, 1, `${traceId} was split over partitions`);
        used.add([...partitions][0]);
    }
    assert.equal(used.size, 6);
});

test('each message carries the id of the request it came in with', () => {
    const messages = toMessages('p1', [trace('t1'), step('t1', 's1')], 'req-0f9c2d1e');
    assert.deepEqual(
        messages.map((m) => m.headers),
        [{ [REQUEST_ID_HEADER]: 'req-0f9c2d1e' }, { [REQUEST_ID_HEADER]: 'req-0f9c2d1e' }]
    );
    assert.equal(toMessages('p1', [trace('t1')])[0].headers, undefined);
});
