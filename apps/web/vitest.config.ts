import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// One run for every web suite: unit tests beside the code they cover in
// features/ and lib/, and screen tests in test/ (only test/ may build a
// QueryClient). Screen tests opt into jsdom per file.
export default defineConfig({
  resolve: {
    alias: {
      '@edition/auth-adapter': resolve(
        import.meta.dirname,
        'lib/auth/adapter.ts',
      ),
      '@edition/auth-config.server': resolve(
        import.meta.dirname,
        'lib/auth/config.server.ts',
      ),
      '@edition/destinations': resolve(
        import.meta.dirname,
        'lib/destinations.ts',
      ),
    },
  },
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    include: [
      'features/**/*.test.{ts,tsx}',
      'lib/**/*.test.{ts,tsx}',
      'test/**/*.test.{ts,tsx}',
    ],
  },
});
