import { describe, expect, it } from 'vitest';

import { outdatedCliRefusal } from '../src/modules/agent-tools/cli-version.js';

describe('the oldest CLI the MCP server serves', () => {
  // Versions compare as numbers, a release outranks its
  // pre-releases, and only the CLI's own user agent is ever refused.
  it.each([
    ['agentrail-cli/0.9.0', '0.10.0', 'agentrail-cli@latest'],
    ['agentrail-cli/0.10.0', '0.9.0', undefined],
    ['agentrail-cli/0.2.0-dev.1', '0.2.0', 'agentrail-cli@latest'],
    // A stable CLI below a pre-release minimum: only `next` reaches it.
    ['agentrail-cli/0.1.0', '0.2.0-dev.3', 'agentrail-cli@next'],
    ['agentrail-cli/0.2.0-dev.10', '0.2.0-dev.9', undefined],
    ['agentrail-cli/0.2.0', '0.2.0-dev.9', undefined],
    ['agentrail-cli/0.2.0', '0.2.0', undefined],
    ['claude-code/2.1.288', '9.0.0', undefined],
    [undefined, '9.0.0', undefined],
  ])('answers %s against minimum %s with %s', (userAgent, minimum, update) => {
    const refusal = outdatedCliRefusal(userAgent, minimum);
    if (update === undefined) {
      expect(refusal).toBeUndefined();
    } else {
      expect(refusal).toContain(`npm install -g ${update}`);
    }
  });
});
