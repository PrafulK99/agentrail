import { defineConfig } from 'vitest/config';

// Reporters and their output location only; test selection stays on Vitest's
// defaults. `root` is pinned here for the same reason every other project in
// this repository pins it: Vitest resolves a relative `outputFile` against
// `process.cwd()`, so without the pin the `{projectRoot}/test-results` output
// declared in nx.json would hold only by coincidence.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/simulation-tokens.xml' },
  },
});
