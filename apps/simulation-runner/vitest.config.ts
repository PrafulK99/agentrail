import { configDefaults, defineConfig } from 'vitest/config';

// The files that drive a real Docker daemon and build the images they run.
// CI drops them from `Backend tests` (`AGENTRAIL_NATIVE_TESTS=skip`) and runs them
// in parallel shards in `Backend image tests` (`AGENTRAIL_NATIVE_TESTS=only` +
// `AGENTRAIL_NATIVE_SHARD=<name>`); unset runs everything. Paths are relative to
// `root`.
const DOCKER_TEST_SHARDS = {
  browser: ['test/browser-image.integration.test.ts'],
  'run-images': ['test/run-images.integration.test.ts'],
  proxy: ['test/network-proxy.integration.test.ts'],
  runtime: [
    'test/agent-container.integration.test.ts',
    'test/attempt-recorder.integration.test.ts',
    'test/inspection-sign-in.integration.test.ts',
    'test/repository-checkout-image.integration.test.ts',
    'test/restore-state.integration.test.ts',
    'test/sdk-setup.integration.test.ts',
    'test/setup-proxy.integration.test.ts',
  ],
} as const;
const DOCKER_TEST_FILES = Object.values(DOCKER_TEST_SHARDS).flat();
const native =
  process.env.AGENTRAIL_NATIVE_TESTS ?? process.env.ARGUS_NATIVE_TESTS;
const nativeShard =
  process.env.AGENTRAIL_NATIVE_SHARD ?? process.env.ARGUS_NATIVE_SHARD;

function resolveNativeInclude(): readonly string[] {
  if (!nativeShard) return DOCKER_TEST_FILES;
  if (!(nativeShard in DOCKER_TEST_SHARDS)) {
    throw new Error(
      `Unknown AGENTRAIL_NATIVE_SHARD "${nativeShard}". Expected one of: ${Object.keys(DOCKER_TEST_SHARDS).join(', ')}`,
    );
  }
  return DOCKER_TEST_SHARDS[nativeShard as keyof typeof DOCKER_TEST_SHARDS];
}

export default defineConfig({
  test: {
    root: import.meta.dirname,
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/simulation-runner.xml' },
    fileParallelism: native !== 'only',
    include:
      native === 'only' ? [...resolveNativeInclude()] : configDefaults.include,
    exclude:
      native === 'skip'
        ? [...configDefaults.exclude, ...DOCKER_TEST_FILES]
        : configDefaults.exclude,
  },
});
