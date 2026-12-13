import { readFileSync, readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  readWorkflowContent,
  workflowContentSchema,
  workflowContentV1Schema,
} from '../src/index.js';

/**
 * Mailer's "send an email", with its operations as the captured Mailer data
 * names them (agentrail/apps/api/test/fixtures/brand-vaults/: `mailer-llms.txt` for
 * `POST https://api.mailer.test/emails`, `npm-mailer.json` for the `mailer`
 * package, `npm-mailer-cli.json` for the `mailer` binary, `mailer-mcp.json`
 * for the remote MCP server and its `emails` tool). The fact ids are
 * placeholders until a captured snapshot exists; each broken variant below is
 * synthetic.
 */
const sendAnEmail = {
  schemaVersion: 1,
  steps: [
    {
      key: 's1',
      title: 'Pick a way in',
      cites: ['01a1a517-edb6-7b77-8b3a-4e69cb9b0001'],
      alternatives: [
        {
          key: 's1a',
          surface: 'sdk',
          match: {
            kind: 'package_install',
            registry: 'npm',
            package: 'mailer',
          },
        },
        {
          key: 's1b',
          surface: 'cli',
          match: { kind: 'command', binary: 'mailer', args: [] },
        },
        {
          key: 's1c',
          surface: 'mcp_server',
          match: { kind: 'mcp_call', server: 'mailer', tool: '*' },
        },
      ],
    },
    {
      key: 's2',
      title: 'Send the email',
      cites: ['01a1a517-edb6-7b77-8b3a-4e69cb9b0002'],
      alternatives: [
        {
          key: 's2a',
          surface: 'api',
          match: {
            kind: 'request',
            method: 'POST',
            host: 'api.mailer.test',
            path: '/emails',
          },
        },
        {
          key: 's2b',
          surface: 'mcp_server',
          match: { kind: 'mcp_call', server: 'mailer', tool: 'emails' },
        },
      ],
    },
  ],
  results: [
    {
      key: 'r1',
      title: 'An email was accepted',
      confirms: 's2',
      signals: [
        {
          kind: 'state_read',
          key: 'r1a',
          request: { method: 'GET', host: 'api.mailer.test', path: '/emails' },
          assertions: [
            {
              op: 'count',
              path: 'data[]',
              value: 1,
              where: { field: 'created_at', createdAfterRunStart: true },
            },
          ],
        },
        {
          kind: 'request',
          key: 'r1b',
          method: 'POST',
          host: 'api.mailer.test',
          path: '/emails',
          status: '2xx',
        },
      ],
    },
  ],
  claimKeys: [],
  seed: [],
};

type Content = typeof sendAnEmail;
type Signal = Content['results'][number]['signals'][number];

function withSignals(signals: readonly unknown[]): unknown {
  const [result] = sendAnEmail.results;
  return { ...sendAnEmail, results: [{ ...result, signals }] };
}

const [stateRead, requestSignal] = sendAnEmail.results[0]!.signals as [
  Signal,
  Signal,
];

describe('workflow content', () => {
  it('accepts a document built from the captured Mailer operations', () => {
    expect(workflowContentV1Schema.safeParse(sendAnEmail).success).toBe(true);
  });

  it.each([
    [
      'a browser match as a signal',
      withSignals([
        {
          kind: 'browser',
          key: 'r1c',
          host: 'mailer.test',
          path: '/emails',
          action: 'Send',
        },
      ]),
    ],
    [
      'a request signal before a state read',
      withSignals([requestSignal, stateRead]),
    ],
    [
      'one key used twice (a signal reusing a step key)',
      withSignals([stateRead, { ...requestSignal, key: 's1' }]),
    ],
    [
      'a result confirming a step that is not in the document',
      {
        ...sendAnEmail,
        results: [{ ...sendAnEmail.results[0], confirms: 's3' }],
      },
    ],
    [
      'a state read as a step match',
      {
        ...sendAnEmail,
        steps: [
          sendAnEmail.steps[0],
          {
            ...sendAnEmail.steps[1],
            alternatives: [
              {
                key: 's2c',
                surface: 'api',
                // The whole state-read signal, so the only thing wrong with
                // it is that a state read is never a step match.
                match: { ...stateRead, key: 's2d' },
              },
            ],
          },
        ],
      },
    ],
  ])('refuses %s', (_case, content) => {
    expect(workflowContentV1Schema.safeParse(content).success).toBe(false);
  });
});

/**
 * Content version 2's two shapes from the workflows LLD (D9), on Mailer's
 * "send an email": a version with no steps, and one written from the
 * attempt that did the job over the API.
 */
const job = {
  text: 'send an email',
  outcome:
    'An email addressed to a recipient was accepted by Mailer for sending.',
};
const noSteps = {
  schemaVersion: 2,
  job,
  writtenFrom: { kind: 'job' },
  steps: [],
  results: [
    {
      key: 'r1',
      title: 'The email was accepted',
      confirms: null,
      signals: [
        { kind: 'judge', key: 'r1a', templateId: 'job_done', slot: 'outcome' },
      ],
    },
  ],
  claimKeys: [],
  seed: [],
};
const fromAttempt = {
  schemaVersion: 2,
  job,
  writtenFrom: {
    kind: 'attempt',
    attemptId: '0195a1c0-0000-7000-8000-0000000000a7',
    result: 'done',
  },
  steps: [
    {
      key: 's1',
      title: 'Send the email',
      cites: [
        {
          record: 'attempt',
          id: '0195a1c0-0000-7000-8000-0000000000a7',
          file: 'network',
          seq: 41,
        },
      ],
      alternatives: [
        {
          key: 's1a',
          surface: 'api',
          match: {
            kind: 'request',
            method: 'POST',
            host: 'api.mailer.test',
            path: '/emails',
          },
        },
      ],
    },
  ],
  results: [
    {
      key: 'r1',
      title: 'The email was accepted',
      confirms: 's1',
      signals: [
        {
          kind: 'request',
          key: 'r1a',
          method: 'POST',
          host: 'api.mailer.test',
          path: '/emails',
          status: '2xx',
        },
      ],
    },
  ],
  claimKeys: [],
  seed: [],
};

/** Version 1 documents read from prod, one per shape (fixtures/stored-workflow-content). */
const prodFolder = new URL(
  './fixtures/stored-workflow-content/',
  import.meta.url,
);
const prodVersion1 = readdirSync(prodFolder)
  .filter((name) => name.endsWith('.json'))
  .map((name): [string, unknown] => [
    name,
    JSON.parse(readFileSync(new URL(name, prodFolder), 'utf8')),
  ]);

describe('workflow content version 2', () => {
  it.each(prodVersion1)(
    'reads the prod version 1 document %s as version 2, unchanged but for the version',
    (_name, document) => {
      expect(readWorkflowContent(document)).toEqual({
        ...(document as object),
        schemaVersion: 2,
        job: null,
        writtenFrom: null,
      });
    },
  );

  it.each([
    ['a version with no steps', noSteps],
    ['a version written from an attempt', fromAttempt],
  ])('reads %s as written', (_name, document) => {
    expect(readWorkflowContent(document)).toEqual(document);
  });

  it.each([
    [
      'a result that confirms a step when there are none',
      {
        ...noSteps,
        results: [{ ...noSteps.results[0], confirms: 's1' }],
      },
    ],
    [
      'a version from the job alone that has a step',
      {
        ...noSteps,
        steps: fromAttempt.steps,
        results: [{ ...noSteps.results[0], confirms: 's1' }],
      },
    ],
    [
      'a version from the job alone judged by another template',
      {
        ...noSteps,
        results: [
          {
            ...noSteps.results[0],
            signals: [
              {
                kind: 'judge',
                key: 'r1a',
                templateId: 'claimed_outcome',
                slot: 'outcome',
              },
            ],
          },
        ],
      },
    ],
    [
      'a result that confirms no step when there are steps',
      {
        ...fromAttempt,
        results: [{ ...fromAttempt.results[0], confirms: null }],
      },
    ],
  ])('refuses %s', (_name, document) => {
    expect(workflowContentSchema.safeParse(document).success).toBe(false);
  });
});
