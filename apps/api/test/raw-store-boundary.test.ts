import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The raw tables are read through `RawEventStore` alone,
 * so the store can move
 * them out of PostgreSQL without a reader left behind. Only these touch them
 * directly.
 */
const ALLOWED = [
  // The Postgres implementation of the store.
  'adapters/raw-store/',
  // The ingest write path: capture writes the raw tables and reads back what
  // it just wrote to answer a replayed call.
  'modules/journey-ingest/repository.ts',
  'modules/journey-ingest/otlp-repository.ts',
  // Ledger retention asks only whether a raw row still names a call before
  // it deletes the call's ledger row; it reads no raw row's content.
  'modules/raw-retention/ledger-repository.ts',
  // `support:journey-remove-reads` deletes recorded reads with their
  // journeys; it moves to the raw store with the ClickHouse deletion path
  // (lld.md §9).
  'modules/journey-linking/remove-reads-repository.ts',
];

const RAW_TABLES = [
  'journey_events',
  'journey_browser_frames',
  'journey_browser_fingerprints',
  'journey_telemetry_spans',
  'journey_telemetry_logs',
];

/**
 * The ingest repositories' read helpers serve capture's replay check only. A
 * module outside ingest calling one would read the raw tables without naming
 * them, so importing them is a raw read too.
 */
const INGEST_READS = [
  'findEvents',
  'findFrameBatches',
  'findFingerprints',
  'findTelemetrySpans',
  'findTelemetryLogs',
];
const INGEST_REPOSITORY = /journey-ingest\/(?:otlp-)?repository(?:\.js)?$/u;

const SOURCE = fileURLToPath(new URL('../src/', import.meta.url));

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

/** The code of a file, its comments blanked, so prose naming a table is no read. */
function codeOf(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/.*$/gmu, '');
}

/**
 * Where code names a raw table as a query does: as a Kysely table or column
 * reference (`'journey_events'`, `'journey_events as e'`,
 * `'journey_events.event'`), or after `from`, `join`, `into`, `update` or
 * `table` in SQL text.
 */
function rawReadsOf(code: string): string[] {
  return RAW_TABLES.filter((table) =>
    [
      new RegExp(
        `\\b(?:selectFrom|insertInto|updateTable|deleteFrom|innerJoin|leftJoin|rightJoin|fullJoin|ref)\\(\\s*['"]${table}(?: as \\w+)?['"]|['"]${table}\\.`,
        'u',
      ),
      new RegExp(`\\b(?:from|join|into|update|table)\\s+${table}\\b`, 'iu'),
    ].some((pattern) => pattern.test(code)),
  );
}

/** The ingest read helpers a file imports from the ingest repositories. */
function ingestReadsOf(code: string): string[] {
  return [
    ...code.matchAll(
      /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gu,
    ),
  ]
    .filter(([, , from]) => INGEST_REPOSITORY.test(from ?? ''))
    .flatMap(([, names]) =>
      (names ?? '')
        .split(',')
        .map((name) => name.trim().split(/\s+as\s+/u)[0] ?? '')
        .filter((name) => INGEST_READS.includes(name)),
    );
}

describe('the raw tables', () => {
  // Fails if someone adds a direct read of a raw table outside the store,
  // e.g. `executor.selectFrom('journey_events')` in a module's repository,
  // or calls an ingest read helper such as `findEvents` from another module.
  it('are read only through the raw event store', () => {
    const offenders = sourceFiles(SOURCE)
      .map((path) => relative(SOURCE, path))
      .filter((path) => !ALLOWED.some((allowed) => path.startsWith(allowed)))
      .flatMap((path) => {
        const code = codeOf(readFileSync(join(SOURCE, path), 'utf8'));
        const reads = [
          ...rawReadsOf(code),
          ...(path.startsWith('modules/journey-ingest/')
            ? []
            : ingestReadsOf(code)),
        ];
        return reads.length === 0 ? [] : [`${path}: ${reads.join(', ')}`];
      });
    expect(offenders).toEqual([]);
  });
});
