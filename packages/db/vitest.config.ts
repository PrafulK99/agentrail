import { defineConfig } from 'vitest/config';

// Test selection stays on Vitest's defaults. Worker fanout stays at two: the
// per-test container budget that originally forced it is gone, but raising it
// to four on the 4-vCPU CI runner starved the deadline-sensitive readiness
// suites and failed three files that pass at two. See issue #92.
//
// `root` is pinned to this directory because Vitest resolves a relative
// `outputFile` against `config.root`, and that defaults to `process.cwd()`
// rather than to the config file's own directory. Every current invocation
// happens to run from the project root, so without this pin the
// `{projectRoot}/test-results` output declared in nx.json would hold only by
// coincidence: move the cwd and the XML lands somewhere Nx neither caches nor
// restores, and the published check quietly loses this project.
//
// A CLI `--exclude` -- which `test:unit` passes -- is appended to the config's
// `exclude` rather than replacing it, so adding one here later is additive.
export default defineConfig({
  test: {
    // Starts one Postgres server for the whole project and migrates the
    // template every leased database is cloned from. Vitest isolates the
    // module registry per test file, so this cannot live in a support module.
    globalSetup: ['./test/support/global-setup.ts'],
    maxWorkers: 2,
    root: import.meta.dirname,
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/db.xml' },
  },
});
