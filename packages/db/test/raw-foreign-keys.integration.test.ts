import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';

import { withDatabaseTestFixture } from './support/database.js';

const RAW_TABLES = [
  'journey_events',
  'journey_browser_frames',
  'journey_browser_fingerprints',
  'journey_telemetry_spans',
  'journey_telemetry_logs',
];

/**
 * The two keys to the ledger that stay: a raw row cannot outlive its call, and
 * a call's telemetry work is deleted before the call (database design 3.2, 3.8).
 */
const KEPT_LEDGER_KEYS = [
  'journey_events.journey_events_call_fkey',
  'journey_telemetry_work.journey_telemetry_work_call_fkey',
];

describe('foreign keys into raw data', () => {
  // Fails if someone adds a foreign key to a raw table, or from another table
  // to the ledger, that retention or ClickHouse-only storage would break: the
  // first workspace in `clickhouse` mode would be refused every journey, member
  // or claim whose event only ClickHouse holds, and ledger retention every call
  // such a key names.
  it('leaves none but the two ledger keys that raw tables and ledger retention allow', async () => {
    await withDatabaseTestFixture(async ({ runtime }) => {
      const { rows } = await sql<{ key: string }>`
        select c.conrelid::regclass::text || '.' || c.conname as key
        from pg_constraint c
        where c.contype = 'f'
          and (
            c.confrelid::regclass::text = any(${sql.val(RAW_TABLES)}::text[])
            or c.confrelid::regclass::text = 'journey_ingest_calls'
          )
        order by 1
      `.execute(runtime.db);
      expect(rows.map((row) => row.key)).toEqual(KEPT_LEDGER_KEYS);
    });
  }, 60_000);
});
