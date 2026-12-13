import { readFileSync, readdirSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Catalogs that describe the whole PostgreSQL server rather than one database.
// Fixtures share a server now, so a test reading one of these sees its
// neighbours' state: `select count(*) from pg_locks where locktype='advisory'`
// counted other tests' migration locks and failed on the interleavings where a
// neighbour held one. Scoping the query to the current database is the honest
// question anyway, since advisory locks and most of this state are per
// database.
const CLUSTER_CATALOGS = [
  'pg_locks',
  'pg_stat_activity',
  'pg_stat_database',
  'pg_prepared_xacts',
  'pg_replication_slots',
];

// Enough to show the author thought about which database they meant.
const SCOPED = /current_database\(\)|datname = \$\d|datname = '/;

const repoRoot = resolve(import.meta.dirname, '../../..');
const TEST_TREES = ['packages/db/test', 'apps/api/test'];

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.isFile() && entry.name.endsWith('.ts') ? [path] : [];
  });
}

describe('cluster-wide catalog reads', () => {
  it('are scoped to the database under test', () => {
    const unscoped: string[] = [];
    for (const tree of TEST_TREES) {
      for (const path of sources(resolve(repoRoot, tree))) {
        const source = readFileSync(path, 'utf8');
        for (const catalog of CLUSTER_CATALOGS) {
          for (const match of source.matchAll(
            new RegExp(`\\b${catalog}\\b`, 'g'),
          )) {
            // The predicate can sit several lines below the FROM clause.
            const window = source.slice(match.index, match.index + 700);
            if (SCOPED.test(window)) continue;
            const line = source.slice(0, match.index).split('\n').length;
            unscoped.push(
              `${relative(repoRoot, path)}:${line} reads ${catalog}`,
            );
          }
        }
      }
    }
    expect(unscoped).toEqual([]);
  });
});
