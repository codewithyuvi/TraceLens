import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Producer } from 'kafkajs';
import { HEADER, sendDeadLetters, topicSettings } from './kafka';

test('one broker by default', () => {
    assert.deepEqual(topicSettings({}), { replicationFactor: 1, minInsyncReplicas: 1, partitions: 6 });
});

test('3 copies need 2 to confirm, unless set', () => {
    assert.deepEqual(topicSettings({ KAFKA_REPLICATION_FACTOR: '3' }), { replicationFactor: 3, minInsyncReplicas: 2, partitions: 6 });
    assert.deepEqual(topicSettings({ KAFKA_REPLICATION_FACTOR: '2' }), { replicationFactor: 2, minInsyncReplicas: 1, partitions: 6 });
    assert.deepEqual(topicSettings({ KAFKA_REPLICATION_FACTOR: '5', KAFKA_MIN_INSYNC_REPLICAS: '3' }), {
        replicationFactor: 5,
        minInsyncReplicas: 3,
        partitions: 6,
    });
});

test('wrong settings stop the worker with a clear message', () => {
    assert.throws(() => topicSettings({ KAFKA_REPLICATION_FACTOR: '0' }), /KAFKA_REPLICATION_FACTOR must be a whole number/);
    assert.throws(() => topicSettings({ KAFKA_REPLICATION_FACTOR: 'three' }), /must be a whole number/);
    assert.throws(
        () => topicSettings({ KAFKA_REPLICATION_FACTOR: '3', KAFKA_MIN_INSYNC_REPLICAS: '4' }),
        /cannot be more than KAFKA_REPLICATION_FACTOR/
    );
});

test('the number of partitions can be set', () => {
    assert.equal(topicSettings({ KAFKA_PARTITIONS: '12' }).partitions, 12);
    assert.equal(topicSettings({ KAFKA_PARTITIONS: '' }).partitions, 6);
    assert.throws(() => topicSettings({ KAFKA_PARTITIONS: '0' }), /KAFKA_PARTITIONS must be a whole number/);
});

test('a dead letter keeps the request id it came with, beside why it failed', async () => {
    const sent: any[] = [];
    const producer = { send: async (record: unknown) => void sent.push(record) } as unknown as Producer;
    const message = { key: Buffer.from('t1'), value: Buffer.from('{}'), offset: '7', timestamp: '1', headers: { [HEADER.requestId]: Buffer.from('req-0f9c2d1e') } };
    await sendDeadLetters(producer, 2, [
        { message, stage: 'read', error: 'Missing projectId' },
        { message: { ...message, headers: undefined }, stage: 'read', error: 'Missing projectId' },
    ]);
    const [withId, without] = sent[0].messages;
    assert.equal(withId.headers[HEADER.requestId], 'req-0f9c2d1e');
    assert.equal(withId.headers[HEADER.error], 'Missing projectId');
    assert.equal(withId.headers[HEADER.sourceOffset], '7');
    assert.equal(without.headers[HEADER.requestId], undefined);
});
