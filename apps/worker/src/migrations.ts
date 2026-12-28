import type { ClickHouseClient } from '@clickhouse/client';
import { ensureTables } from './schema';

// ClickHouse changes, in order. Each runs once per database, recorded in schema_migrations.
//
// To change a table, add a migration at the end with the next version number. Never edit, remove
// or renumber one that has been released: installs that already ran it would never see the change.
// Write each so that running it twice is harmless (IF NOT EXISTS, IF EXISTS), since two workers
// starting together can both run it. For example:
//
//   {
//       version: 2,
//       name: 'Add environment to traces',
//       up: (ch) => ch.command({ query: `ALTER TABLE traces ADD COLUMN IF NOT EXISTS environment LowCardinality(String) DEFAULT ''` }),
//   },
export interface Migration {
    version: number;
    name: string;
    up: (clickhouse: ClickHouseClient) => Promise<unknown>;
}

export const MIGRATIONS: Migration[] = [
    {
        version: 1,
        // Also moves tables made before duplicates were dropped to ReplacingMergeTree, keeping their rows
        name: 'Create the traces and observations tables',
        up: ensureTables,
    },
];
