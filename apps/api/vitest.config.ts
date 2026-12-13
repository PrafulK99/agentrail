import { configDefaults, defineConfig } from 'vitest/config';

// Test selection stays on Vitest's defaults. Measured on the earlier 4-vCPU
// CI runner, same VM, three VMs: two isolated workers 251s, four 186s, four
// sharing each worker's module registry 131s -- re-importing the app for every
// file was over a quarter of all worker time. The runner now has 8 vCPUs; six
// workers leave headroom for the shared Postgres server and the child
// processes some tests start. VITEST_MAX_WORKERS overrides it locally. Sharing is safe only while test files
// restore the process-global state they touch (env, SDK clients). See #92.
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
    // template every leased database is cloned from. Module registries are
    // per worker -- per file where isolated -- so this cannot live in a
    // support module.
    globalSetup: ['./test/support/global-setup.ts'],
    maxWorkers: Number(process.env.VITEST_MAX_WORKERS) || 6,
    isolate: false,
    // Six workers saturate the runner, so a test that takes milliseconds
    // alone can take seconds; Vitest's 5s default then fails it spuriously.
    testTimeout: 30_000,
    root: import.meta.dirname,
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/api.xml' },
    // Checked by the compiler under `typecheck`; they hold no runtime test,
    // and Vitest fails a file with none.
    exclude: [
      ...configDefaults.exclude,
      'test/agentrail-browser-parity.test.ts',
      'test/contracts-database-enum-parity.test.ts',
      'test/contracts-journey-linkage-parity.test.ts',
    ],
  },
});
