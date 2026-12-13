import { defineConfig } from 'vitest/config';

// Reporters and their output location only; test selection stays on Vitest's
// defaults. `root` is pinned for the reason every project here pins it:
// Vitest resolves a relative `outputFile` against `process.cwd()`, so the
// `{projectRoot}/test-results` output declared in nx.json would otherwise
// hold only by coincidence.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/credential-gateway.xml' },
  },
});
