import { defineConfig } from 'vitest/config';

// `root` is pinned so the junit report lands in `{projectRoot}/test-results`,
// as nx.json declares for every project.
export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    root: import.meta.dirname,
    environment: 'jsdom',
    include: ['test/**/*.test.tsx'],
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/agent-views.xml' },
  },
});
