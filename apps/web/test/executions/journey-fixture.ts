import type { SimulationJourneyStep } from '@agentrail/contracts';
import type { Journey } from '../../features/executions/journey-view';

// One attempt's journey shaped as the API sends it, modelled on a Claude Code
// run asked to send an invoice email with Mailer: it read the project and
// Next.js's own docs, installed mailer, fetched Mailer's idempotency page from
// memory, wrote lib/email.ts, failed lint once, fixed it, and finished.

const step = (
  fields: Pick<
    SimulationJourneyStep,
    'seq' | 'action' | 'input' | 'subject' | 'check' | 'startSeconds'
  > &
    Partial<SimulationJourneyStep>,
): SimulationJourneyStep => ({
  lastSeq: fields.seq,
  count: 1,
  tool: 'Bash',
  failed: false,
  surface: 'computer',
  web: null,
  network: [],
  files: [],
  ...fields,
});

export const journey: Journey = {
  attempt: 1,
  steps: 11,
  seconds: 272,
  stages: [
    {
      stage: 'understand',
      state: 'reached',
      seconds: 22,
      entries: [
        {
          after: null,
          startSeconds: 0,
          seconds: 22,
          steps: [
            step({
              seq: 1,
              lastSeq: 9,
              count: 9,
              startSeconds: 0,
              action: 'read_project',
              subject: 'package.json',
              check: null,
              tool: 'Read',
              input: 'package.json',
            }),
          ],
        },
      ],
    },
    {
      stage: 'research',
      state: 'reached',
      seconds: 48,
      entries: [
        {
          after: null,
          startSeconds: 22,
          seconds: 48,
          steps: [
            step({
              seq: 10,
              startSeconds: 22,
              action: 'read_package_docs',
              subject: 'next',
              check: null,
              tool: 'Read',
              input:
                'node_modules/next/dist/docs/01-app/02-guides/environment-variables.md',
            }),
            step({
              seq: 11,
              startSeconds: 30,
              action: 'web_fetch',
              subject: null,
              check: null,
              tool: 'WebFetch',
              input:
                'https://mailer.test/docs/dashboard/emails/idempotency-keys',
              web: {
                kind: 'page',
                url: 'https://mailer.test/docs/dashboard/emails/idempotency-keys',
                found: 'typed',
                site: { kind: 'workspace_product', name: 'Mailer' },
              },
              network: [
                {
                  host: 'mailer.test',
                  connections: 2,
                  sent: 3_100,
                  received: 48_000,
                },
              ],
            }),
          ],
        },
      ],
    },
    {
      stage: 'install',
      state: 'reached',
      seconds: 18,
      entries: [
        {
          after: null,
          startSeconds: 70,
          seconds: 18,
          steps: [
            step({
              seq: 12,
              startSeconds: 70,
              action: 'install',
              subject: 'mailer',
              check: null,
              input: 'npm install mailer',
              network: [
                {
                  host: 'registry.npmjs.org',
                  connections: 4,
                  sent: 9_000,
                  received: 820_000,
                },
              ],
            }),
          ],
        },
      ],
    },
    {
      stage: 'build',
      state: 'reached',
      seconds: 96,
      entries: [
        {
          after: null,
          startSeconds: 88,
          seconds: 70,
          steps: [
            step({
              seq: 16,
              startSeconds: 88,
              action: 'edit_files',
              subject: 'lib/email.ts',
              check: null,
              tool: 'Write',
              input: 'lib/email.ts',
            }),
            step({
              seq: 17,
              lastSeq: 18,
              count: 2,
              startSeconds: 120,
              action: 'edit_files',
              subject: 'app/api/invoices/route.ts',
              check: null,
              tool: 'Edit',
              input: 'app/api/invoices/route.ts',
            }),
          ],
        },
        {
          after: 'verify',
          startSeconds: 190,
          seconds: 26,
          steps: [
            step({
              seq: 22,
              startSeconds: 190,
              action: 'edit_files',
              subject: 'lib/email.ts',
              check: null,
              tool: 'Edit',
              input: 'lib/email.ts',
            }),
          ],
        },
      ],
    },
    {
      stage: 'verify',
      state: 'reached',
      seconds: 54,
      entries: [
        {
          after: null,
          startSeconds: 158,
          seconds: 32,
          steps: [
            step({
              seq: 19,
              lastSeq: 20,
              count: 2,
              startSeconds: 158,
              action: 'check',
              subject: null,
              check: 'lint',
              input: 'npm run lint',
              failed: true,
            }),
          ],
        },
        {
          after: 'build',
          startSeconds: 216,
          seconds: 22,
          steps: [
            step({
              seq: 23,
              startSeconds: 216,
              action: 'check',
              subject: null,
              check: 'start_app',
              input: 'npm run dev',
            }),
          ],
        },
      ],
    },
    {
      stage: 'finish',
      state: 'reached',
      seconds: 34,
      entries: [
        {
          after: null,
          startSeconds: 238,
          seconds: 34,
          steps: [
            step({
              seq: 25,
              startSeconds: 238,
              action: 'edit_files',
              subject: 'README.md',
              check: null,
              tool: 'Edit',
              input: 'README.md',
            }),
            step({
              seq: 26,
              startSeconds: 262,
              action: 'final_answer',
              subject: null,
              check: null,
              tool: null,
              input: 'Invoice emails now send through Mailer.',
            }),
          ],
        },
      ],
    },
  ],
  networkRecorded:
    'Every lookup and connection the agent made; page addresses inside encrypted connections are not seen.',
  damagedLines: [],
  browser: null,
};
