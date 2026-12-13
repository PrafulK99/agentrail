import { describe, expect, it } from 'vitest';

import { attemptAgentPrompt } from '../../src/prompts/brand-vaults/attempt-agent.js';
import { explorerPrompt } from '../../src/prompts/brand-vaults/explorer.js';
import {
  accountSection,
  keyMakerPrompt,
  type HandedAccount,
} from '../../src/prompts/brand-vaults/key-maker.js';

/**
 * Every acting agent that is handed our saved login (the key maker, the
 * explorer on an MCP server, a job attempt on a CLI) is told where its
 * password is, never the password: the value is in `PRODUCT_PASSWORD`,
 * never in the prompt text (parent's ruling, 2026-11-21). Fails if someone
 * prints the password into any kind's prompt.
 */

// An JobBoard login made through its API: the browser holds no session,
// so the password is handed over.
const PASSWORD = 'made-up-password-7c1e';
const account: HandedAccount = {
  login: 'test+jobboard@agentrail.example',
  browserSignedIn: false,
  password: PASSWORD,
  signInUrl: 'https://jobboard.test/login',
};

const prompts: Record<string, string> = {
  keys: keyMakerPrompt({
    surface: 'API at jobboard.test',
    keysPage: '',
    docsVariable: '',
    existingKey: false,
    account,
    mail: true,
  }),
  explore: explorerPrompt({
    company: { name: 'JobBoard', domain: 'jobboard.test' },
    surface: {
      kind: 'mcp_server',
      address: 'https://mcp.jobboard.test/mcp',
      connectedAs: null,
      account,
    },
    lines: [{ name: 'JobBoard', about: null }],
    access: 'Nothing is stored for this server.',
    turnLimit: 60,
    attemptShortId: '0195b2aa',
    mail: true,
  }),
  job: attemptAgentPrompt({
    company: { name: 'JobBoard', domain: 'jobboard.test' },
    line: 'JobBoard',
    job: 'apply to a gig',
    outcome: undefined,
    surface: { kind: 'cli', address: 'jobboard' },
    access: '',
    account: accountSection(account, {
      mail: true,
      anotherSignIn: 'Sign it in as the login above.',
      ssoOnly: 'Stop if it offers only GitHub or Google.',
      noSession: 'Sign the tool in when it asks.',
    }),
    needsFirst: undefined,
    seenIn: undefined,
    knownNames: [],
    docs: { pages: [], home: undefined },
    turnLimit: 30,
    attemptShortId: '0195b2aa',
  }),
};

describe("a saved login's password in an acting agent's prompt", () => {
  it.each(Object.entries(prompts))(
    'the %s prompt names the variable, never the value',
    (_kind, prompt) => {
      expect(prompt).not.toContain(PASSWORD);
      expect(prompt).toContain(
        '<password>in the environment variable PRODUCT_PASSWORD</password>',
      );
    },
  );
});
