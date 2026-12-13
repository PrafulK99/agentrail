import { describe, expect, it } from 'vitest';

import { nextFileNumber } from '../../src/modules/simulation-persona/simulated-user-record.js';

/**
 * The next simulated-user file's number. Table-driven: one rule.
 *
 * What would make this fail in production: numbering by a count of the
 * attempt's files. After a failed write gives up file 1, the attempt holds
 * only file 2, a count says 2 again, and the store, which never replaces a
 * file, refuses the action's record.
 */
describe("the next simulated-user file's number", () => {
  const prefix = 'records/run_7f3a/exe_91c2/simulated-user';
  const cases: ReadonlyArray<readonly [string, readonly string[], number]> = [
    ['the first file', [], 1],
    ['after two files', [`${prefix}/1.json`, `${prefix}/2.json`], 3],
    ['after file 1 was given up', [`${prefix}/2.json`], 3],
    ['numbers, not text', [`${prefix}/9.json`, `${prefix}/10.json`], 11],
  ];

  it.each(cases)('%s', (_name, keys, next) => {
    expect(nextFileNumber(keys)).toBe(next);
  });
});
