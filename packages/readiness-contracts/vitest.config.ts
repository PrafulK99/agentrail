import { defineConfig } from 'vitest/config';

// Reporters and their output location only; test selection stays on Vitest's
// defaults.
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
    root: import.meta.dirname,
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/readiness-contracts.xml' },
  },
});
