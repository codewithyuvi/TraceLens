// How many events wait in Kafka for this worker group, per partition: the newest event's offset
// minus how far the group has read. A partition the group has never read counts everything still
// in Kafka (from the oldest kept event), since the worker reads topics from the beginning.
export function lagFrom(
    ends: { partition: number; high: string; low: string }[],
    committed: { partition: number; offset: string }[]
) {
    return ends.map(({ partition, high, low }) => {
        const read = Number(committed.find((c) => c.partition === partition)?.offset ?? -1);
        const from = read >= 0 ? read : Number(low);
        return { partition, lag: Math.max(0, Number(high) - from) };
    });
}
