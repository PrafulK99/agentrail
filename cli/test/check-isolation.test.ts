import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Every file of the CLI's own source that `entry` reaches by its imports. */
function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const { importedFiles } = ts.preProcessFile(
      readFileSync(file, 'utf8'),
      true,
      true,
    );
    for (const { fileName } of importedFiles) {
      if (!fileName.startsWith('.')) continue;
      queue.push(resolve(dirname(file), fileName.replace(/\.js$/u, '.ts')));
    }
  }
  return seen;
}

describe('what agentrail check loads', () => {
  // Fails if someone imports, even transitively, the CLI's telemetry,
  // update check, session or sign-in code from the check: it would then run
  // beside a scan that promises to contact only the site it scans.
  it('reaches none of the signed-in commands’ code', () => {
    const files = [...reachable(join(src, 'commands', 'check.ts'))].map(
      (file) => file.slice(src.length + 1),
    );
    expect(files).toContain('commands/check.ts');
    for (const forbidden of [
      'instrumentation.ts',
      'updates.ts',
      'runtime.ts',
      'program.ts',
      'session.ts',
      'environments.ts',
      'discovery.ts',
      'mcp.ts',
      'login.ts',
      'credentials.ts',
      'catalog.ts',
    ])
      expect(files).not.toContain(forbidden);
  });

  // Fails if cli.ts loads the full program (and with it the telemetry and
  // the update check) at the top level instead of only for other commands.
  it('is dispatched by cli.ts before the program is loaded', () => {
    const { importedFiles } = ts.preProcessFile(
      readFileSync(join(src, 'cli.ts'), 'utf8'),
      true,
      true,
    );
    const source = readFileSync(join(src, 'cli.ts'), 'utf8');
    expect(source).not.toMatch(/^import\s/mu);
    expect(importedFiles.map((file) => file.fileName).sort()).toEqual([
      './commands/check.js',
      './program.js',
      './runtime.js',
    ]);
  });
});
