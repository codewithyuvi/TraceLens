import { prisma, createLogger } from '@llm-obs/db';
import { clickhouse } from './clickhouse';

const log = createLogger('worker');

const EVERY_MS = 60 * 60 * 1000;

// Delete the traces and steps of each project that are older than its retention setting
export async function deleteOldTraces() {
    const projects = await prisma.project.findMany({
        where: { retentionDays: { not: null } },
        select: { id: true, retentionDays: true },
    });

    for (const { id, retentionDays } of projects) {
        const cutoff = new Date(Date.now() - retentionDays! * 24 * 60 * 60 * 1000);
        const query_params = { project: id, cutoff: cutoff.toISOString().replace('T', ' ').replace('Z', '') };
        const old = `project_id = {project:String} AND timestamp < {cutoff:DateTime64(3, 'UTC')}`;

        const result = await clickhouse.query({
            query: `SELECT count() AS count FROM traces FINAL WHERE ${old}`,
            query_params,
            format: 'JSONEachRow',
        });
        const [{ count }] = await result.json<{ count: string }>();
        if (Number(count) === 0) continue;

        // Steps go first, so a step is never left without its trace showing why
        await clickhouse.command({
            query: `DELETE FROM observations WHERE project_id = {project:String}
                AND (start_time < {cutoff:DateTime64(3, 'UTC')} OR trace_id IN (SELECT trace_id FROM traces WHERE ${old}))`,
            query_params,
        });
        await clickhouse.command({ query: `DELETE FROM traces WHERE ${old}`, query_params });
        log.info(`Deleted ${count} traces older than ${retentionDays} days`, { projectId: id });
    }
}

// Runs now and then every hour. A failed run is tried again at the next one.
export function startRetention() {
    const run = () =>
        deleteOldTraces().catch((err) => log.error('Deleting old traces failed', { err }));
    void run();
    setInterval(run, EVERY_MS).unref();
}
