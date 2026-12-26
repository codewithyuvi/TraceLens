import { test } from 'node:test';
import assert from 'node:assert/strict';
import { topicSettings } from './kafka';

test('one broker by default', () => {
    assert.deepEqual(topicSettings({}), { replicationFactor: 1, minInsyncReplicas: 1 });
});

test('3 copies need 2 to confirm, unless set', () => {
    assert.deepEqual(topicSettings({ KAFKA_REPLICATION_FACTOR: '3' }), { replicationFactor: 3, minInsyncReplicas: 2 });
    assert.deepEqual(topicSettings({ KAFKA_REPLICATION_FACTOR: '2' }), { replicationFactor: 2, minInsyncReplicas: 1 });
    assert.deepEqual(topicSettings({ KAFKA_REPLICATION_FACTOR: '5', KAFKA_MIN_INSYNC_REPLICAS: '3' }), {
        replicationFactor: 5,
        minInsyncReplicas: 3,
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
