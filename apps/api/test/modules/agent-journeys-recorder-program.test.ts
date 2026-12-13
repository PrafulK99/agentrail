import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { RECORDER_DEPENDENCIES } from '../../src/modules/agent-journeys/recorder-program.js';

describe("the journey recorder's package", () => {
  // Fails if someone bumps the version the sandbox installs without the one
  // the recorder is type-checked against, or the other way round.
  it('is installed in the sandbox at the version the API type-checks against', () => {
    const { dependencies, devDependencies } = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const installed = { ...devDependencies, ...dependencies };
    for (const [name, version] of Object.entries(RECORDER_DEPENDENCIES))
      expect(installed[name], name).toBe(version);
  });
});
