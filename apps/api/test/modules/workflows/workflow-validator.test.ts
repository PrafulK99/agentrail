import { describe, expect, it } from 'vitest';

import { buildWorkflowContent } from '../../../src/modules/workflows/workflow-content.js';
import { validateWorkflow } from '../../../src/modules/workflows/workflow-validator.js';
import type { WorkflowDraft } from '../../../src/prompts/setup-generation/workflows.js';
import {
  CONTEXT_DEV_FACT,
  contextDevSnapshot,
  MAILER,
  MAILER_FACT,
  mailerFacts,
  mailerSnapshot,
  vaultFact,
  vaultFactId,
} from '../../support/brand-vault-snapshots.js';

/** The starters the workflow call was given, as names. */
const STARTERS = [{ name: 'nextjs' }, { name: 'tally-nextjs' }];

const draft: WorkflowDraft = {
  title: 'Send an email',
  steps: [{ title: 'Send the email', facts: [MAILER_FACT.sendApi] }],
  results: [
    {
      title: 'An email was accepted',
      confirmsStep: 1,
      confirmedBy: MAILER_FACT.sendApi,
      readBack: null,
      repoFile: null,
    },
  ],
  seeds: [],
  starter: 'nextjs',
  personFirst: [],
  overlayFiles: [],
};

function validate(snapshot = mailerSnapshot(), candidate = draft) {
  const { content } = buildWorkflowContent(snapshot, candidate);
  return validateWorkflow({
    snapshot,
    starters: STARTERS,
    draft: candidate,
    content,
  });
}

describe('validateWorkflow', () => {
  it("accepts a draft of Mailer's send operation", () => {
    expect(validate()).toMatchObject({ kind: 'valid' });
  });

  it('refuses a draft citing a fact the vault version does not have', () => {
    const missing = '0194a1d8-2b3c-7d4e-8f50-ffffffffffff';
    const outcome = validate(mailerSnapshot(), {
      ...draft,
      steps: [
        { title: 'Send the email', facts: [MAILER_FACT.sendApi, missing] },
      ],
    });

    expect(outcome).toEqual({
      kind: 'rejected',
      reasons: [`The fact ${missing} is not in this vault version.`],
    });
  });

  it('refuses a step fact that gives no way to recognise the step', () => {
    // A server name with no letter or digit an agent can use: the server has
    // no name its calls could carry (`mcpServerName`), so the MCP operation
    // matches nothing.
    const facts = mailerFacts().map((one) =>
      one.id === MAILER_FACT.mcpServerName
        ? { ...one, value: { name: '···' } }
        : one,
    );
    const outcome = validate(mailerSnapshot(facts), {
      ...draft,
      steps: [
        {
          title: 'Send the email',
          facts: [MAILER_FACT.sendApi, MAILER_FACT.sendMcp],
        },
      ],
    });

    expect(outcome).toMatchObject({
      kind: 'rejected',
      reasons: [
        expect.stringContaining(`The fact ${MAILER_FACT.sendMcp} gives no way`),
      ],
    });
  });

  // Fails if someone lets a surface's fact stand alone as a step again: the
  // shape of 20 of Agentrail's 21 workflows that never turned ready on prod
  // (2026-11-16), "use the MCP server to block an agent at the edge", any tool.
  it('refuses a step that cites only a surface, with no operation or documented step', () => {
    const outcome = validate(mailerSnapshot(), {
      ...draft,
      steps: [
        { title: 'Use the MCP server', facts: [MAILER_FACT.mcpServerName] },
      ],
    });

    expect(outcome).toMatchObject({
      kind: 'rejected',
      reasons: [
        expect.stringContaining(
          'The step "Use the MCP server" names no operation or documented step',
        ),
      ],
    });
  });

  // Fails if someone refuses a surface cited beside an operation: it is the
  // way in the rule still allows (2026-11-16), and Mailer's MCP server is one.
  it('accepts a surface beside the operation, as another way in', () => {
    expect(
      validate(mailerSnapshot(), {
        ...draft,
        steps: [
          {
            title: 'Send the email',
            facts: [MAILER_FACT.sendApi, MAILER_FACT.mcpServerName],
          },
        ],
      }),
    ).toMatchObject({ kind: 'valid' });
  });

  // Fails if someone accepts a blank title: stored trimmed it is empty, which
  // the database refuses, rolling back every workflow in the store.
  it('refuses a draft with a blank title', () => {
    expect(validate(mailerSnapshot(), { ...draft, title: '  ' })).toEqual({
      kind: 'rejected',
      reasons: ['The workflow has no title.'],
    });
  });
});

describe('validateWorkflow, overlay files', () => {
  it.each([
    ['an absolute path', '/etc/profile'],
    ['a path that climbs out', '../.bashrc'],
    ['a path that climbs out midway', 'src/../../.bashrc'],
    ['an empty path', ''],
    ['a directory', 'src/'],
    ['a directory named by a dot', 'src/.'],
  ])('refuses %s', (_name, path) => {
    const outcome = validate(mailerSnapshot(), {
      ...draft,
      personFirst: [],
      overlayFiles: [{ path, content: 'export MAILER_API_KEY=re_test' }],
    });

    expect(outcome).toEqual({
      kind: 'rejected',
      reasons: [
        `The overlay file "${path}" must be a relative path to a file inside the repository, with no "..".`,
      ],
    });
  });
});

// The API's own description of POST /emails, which a seed is sent from.
const describedSend = mailerSnapshot([
  ...mailerFacts(),
  vaultFact(vaultFactId(0x9e1), MAILER.api, 'api_operation', {
    method: 'POST',
    path: '/emails',
    responses: {},
  }),
]);

describe('validateWorkflow, a seed', () => {
  // Fails if someone drops the JSON check (the seed would run with no body),
  // or the described-operation check (the runtime finds no api_operation to
  // send the seed from, and the run cannot start).
  it.each([
    {
      seed: 'a body that is not JSON',
      snapshot: describedSend,
      bodyJson: '{"to":',
      reason: `The seed ${MAILER_FACT.sendApi} has a body that is not JSON.`,
    },
    {
      seed: "an operation the API's description doesn't list",
      snapshot: mailerSnapshot(),
      bodyJson: '{"to":"a@example.com"}',
      reason: `The seed ${MAILER_FACT.sendApi} names an operation the API's description doesn't list, so it cannot be sent.`,
    },
  ])('refuses a seed with $seed', ({ snapshot, bodyJson, reason }) => {
    const outcome = validate(snapshot, {
      ...draft,
      seeds: [{ operation: MAILER_FACT.sendApi, bodyJson }],
    });

    expect(outcome).toEqual({ kind: 'rejected', reasons: [reason] });
  });
});

describe('validateWorkflow, the starting state', () => {
  // Fails if someone accepts a starter name the call was never given: the
  // store would find no starter for it and throw, losing every workflow of
  // the generation.
  it('refuses a starter not in <starters>', () => {
    expect(
      validate(mailerSnapshot(), { ...draft, starter: 'tally-nextjs' }),
    ).toMatchObject({
      kind: 'valid',
    });
    expect(
      validate(mailerSnapshot(), { ...draft, starter: 'next.js' }),
    ).toEqual({
      kind: 'rejected',
      reasons: [
        'The starter "next.js" is not in <starters>: give the "name" of one of them, exactly as written.',
      ],
    });
  });

  // context.dev's quickstart calls the SDK inside example.mts. Fails if
  // someone checks only a config edit's file again: the draft passes, and
  // the run starts from a starter with no example.mts for the step to edit.
  const scrape = {
    ...draft,
    title: 'Fetch example.com main content as Markdown with TypeScript',
    steps: [
      { title: 'Install the SDK', facts: [CONTEXT_DEV_FACT.install] },
      { title: 'Scrape the page', facts: [CONTEXT_DEV_FACT.scrapeCall] },
      { title: 'Run the example', facts: [CONTEXT_DEV_FACT.runExample] },
    ],
    results: [
      {
        title: 'The example printed the page',
        confirmsStep: 3,
        confirmedBy: CONTEXT_DEV_FACT.runExample,
        readBack: null,
        repoFile: null,
      },
    ],
  };

  it('refuses an SDK step whose file the starting state lacks', () => {
    expect(validate(contextDevSnapshot(), scrape)).toEqual({
      kind: 'rejected',
      reasons: [
        `The documented step ${CONTEXT_DEV_FACT.scrapeCall} reads or edits example.mts: give it as an overlay file, as it is before the step.`,
      ],
    });
  });

  it('accepts it with the file in the overlay', () => {
    expect(
      validate(contextDevSnapshot(), {
        ...scrape,
        overlayFiles: [
          {
            path: 'example.mts',
            content:
              'import ContextDev from "context.dev";\n\nconst client = new ContextDev({ apiKey: process.env.CONTEXT_DEV_API_KEY });\n',
          },
        ],
      }),
    ).toMatchObject({ kind: 'valid' });
  });
});
