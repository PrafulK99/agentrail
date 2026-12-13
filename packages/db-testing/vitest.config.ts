import { defineConfig } from 'vitest/config';

// `root` is pinned to this directory because Vitest resolves a relative
// `outputFile` against `config.root`, and that defaults to `process.cwd()`
// rather than to the config file's own directory. Without this pin the
// `{projectRoot}/test-results` output declared in nx.json would hold only by
// coincidence.
//
// This package's own tests start their containers explicitly rather than
// through a shared host, so there is no worker fanout to bound here.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/db-testing.xml' },
  },
});
