import { readWorkflowContent } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { knownGoodAsk } from '../../../src/modules/workflows/known-good-ask.js';
import { buildWorkflowContent } from '../../../src/modules/workflows/workflow-content.js';
import {
  MAILER_FACT,
  mailerSnapshot,
} from '../../support/brand-vault-snapshots.js';

describe('knownGoodAsk', () => {
  // Fails if someone gives the agent only one way per step: a known-good run
  // that can't use the CLI or the MCP server would fail a workflow whose API
  // way works, or pass one whose only working way it never tried.
  it("gives every way to do each step of Mailer's send-an-email workflow", () => {
    const { content: written } = buildWorkflowContent(mailerSnapshot(), {
      title: 'Send an email',
      steps: [
        {
          title: 'Pick a way in',
          facts: [
            MAILER_FACT.sdkPackage,
            MAILER_FACT.cliBinary,
            MAILER_FACT.mcpServerName,
            MAILER_FACT.apiHost,
          ],
        },
        {
          title: 'Send the email',
          facts: [MAILER_FACT.sendApi, MAILER_FACT.sendMcp],
        },
      ],
      results: [
        {
          title: 'An email was accepted',
          confirmsStep: 2,
          confirmedBy: MAILER_FACT.sendApi,
          readBack: null,
          repoFile: null,
        },
      ],
      seeds: [],
      starter: 'nextjs',
      personFirst: [],
      overlayFiles: [],
    });
    const content = readWorkflowContent(written);

    expect(
      knownGoodAsk({
        title: 'Send an email',
        content,
        productStart: 'test_account',
      }),
    ).toBe(
      [
        'Do this job: Send an email.',
        "Use the test account that is set up for you; its key is in the environment, so don't create one.",
        'Take these steps in order:',
        '1. Pick a way in. Any one of:',
        '   - install the mailer package from npm',
        '   - run `mailer`',
        '   - the mailer MCP server',
        '   - a request to https://api.mailer.test',
        '2. Send the email. Any one of:',
        '   - POST https://api.mailer.test/emails',
        "   - the mailer MCP server's emails tool",
        'When you are done, check that it worked, and say whether it did.',
      ].join('\n'),
    );
  });

  // Fails if someone names a step by its key minus its first letter, as the
  // ask did ("after step pply_mcp" on prod, 2026-11-19), or prints a `*`
  // server as a server called "*".
  it("names a check's step by its number, and a `*` server as any server", () => {
    const { content: written } = buildWorkflowContent(mailerSnapshot(), {
      title: 'Send an email',
      steps: [
        { title: 'Pick a way in', facts: [MAILER_FACT.apiHost] },
        { title: 'Send the email', facts: [MAILER_FACT.sendApi] },
      ],
      results: [
        {
          title: 'An email was accepted',
          confirmsStep: 2,
          confirmedBy: MAILER_FACT.sendApi,
          readBack: null,
          repoFile: null,
        },
      ],
      seeds: [],
      starter: 'nextjs',
      personFirst: [],
      overlayFiles: [],
    });
    const content = readWorkflowContent(written);
    const [first, second] = content.steps;
    const [result] = content.results;
    if (!first || !second || !result) throw new Error('expected two steps');
    const named = {
      ...content,
      steps: [
        first,
        {
          ...second,
          key: 'send_mcp',
          alternatives: [
            ...second.alternatives,
            {
              key: 'send_any_mcp',
              surface: 'mcp_server' as const,
              match: {
                kind: 'mcp_call' as const,
                server: '*',
                tool: 'send_email',
              },
            },
          ],
        },
      ],
      results: [
        {
          ...result,
          signals: [
            {
              kind: 'output' as const,
              key: 'sent_output',
              step: 'send_mcp',
              text: 'Email sent',
            },
          ],
        },
      ],
    };

    const ask = knownGoodAsk({
      title: 'Send an email',
      content: named,
      productStart: 'sign_up',
    });
    expect(ask).toContain("   - any MCP server's send_email tool");
    expect(ask).toContain('- after step 2, the output shows `Email sent`');
  });
});
