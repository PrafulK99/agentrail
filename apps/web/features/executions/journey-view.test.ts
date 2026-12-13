import type { SimulationJourneyStep } from '@agentrail/contracts';
import { expect, it } from 'vitest';
import { journey } from '../../test/executions/journey-fixture';
import { stepLabel, stepsInOrder } from './journey-view';

it('replays the steps in the order taken, across a return to a stage', () => {
  expect(stepsInOrder(journey).map(({ step }) => step.seq)).toEqual([
    1, 10, 11, 12, 16, 17, 19, 22, 23, 25, 26,
  ]);
});

const step = (
  fields: Pick<
    SimulationJourneyStep,
    'action' | 'tool' | 'input' | 'subject' | 'check'
  > &
    Partial<SimulationJourneyStep>,
): SimulationJourneyStep => ({
  seq: 4,
  lastSeq: 4,
  count: 1,
  startSeconds: 12,
  failed: false,
  surface: 'computer',
  web: null,
  network: [],
  files: [],
  ...fields,
});

it.each([
  {
    step: step({
      action: 'check',
      tool: 'Bash',
      input: 'npx vitest run --reporter=dot',
      subject: null,
      check: 'tests',
    }),
    label: 'Ran tests',
  },
  {
    step: step({
      action: 'check',
      tool: 'Bash',
      input: 'npm run build',
      subject: null,
      check: 'build',
      lastSeq: 5,
      count: 2,
    }),
    label: 'Ran a build ×2',
  },
  {
    step: step({
      action: 'install',
      tool: 'Bash',
      input: 'pnpm add mailer @react-email/components',
      subject: 'mailer, @react-email/components',
      check: null,
    }),
    label: 'Installed mailer, @react-email/components',
  },
  {
    step: step({
      action: 'edit_files',
      tool: 'Edit',
      input: 'app/api/invoices/route.ts',
      subject: 'app/api/invoices/route.ts, lib/email.ts, lib/invoices.ts',
      check: null,
      lastSeq: 6,
      count: 3,
    }),
    label: 'Edited route.ts and 2 more',
  },
  {
    step: step({
      action: 'edit_files',
      tool: 'Edit',
      input: 'app/api/invoices/route.ts',
      subject: 'app/api/invoices/route.ts',
      check: null,
      lastSeq: 6,
      count: 3,
    }),
    label: 'Edited route.ts ×3',
  },
  {
    step: step({
      action: 'read_package_docs',
      tool: 'Bash',
      input: 'ls node_modules/next/dist/docs',
      subject: 'next, mailer',
      check: null,
      lastSeq: 21,
      count: 3,
    }),
    label: 'Read next and mailer docs',
  },
  {
    step: step({
      action: 'command',
      tool: 'Bash',
      input: 'ls -la',
      subject: null,
      check: null,
    }),
    label: 'Ran a command',
  },
  // Fails if someone labels a browser call that reached no page by its
  // code, or as using the browser: it read the page it was on.
  {
    step: step({
      action: 'browse',
      tool: 'mcp__playwright__browser_evaluate',
      input: '{"function":"() => document.body.innerText"}',
      subject: null,
      check: null,
      surface: 'website',
      web: {
        kind: 'page',
        url: 'https://www.agentrail.co/',
        found: 'typed',
        site: { kind: 'workspace_product', name: 'Agentrail' },
      },
    }),
    label: 'Read the page',
  },
  // Fails if someone labels a browser call on no page by its code: listing
  // the tabs before any page opened read as `{"action":"list"}`.
  {
    step: step({
      action: 'browse',
      tool: 'mcp__playwright__browser_tabs',
      input: '{"action":"list"}',
      subject: null,
      check: null,
    }),
    label: 'Listed the browser’s tabs',
  },
  // Fails if someone shows a page's query in its label: a token minted
  // during the run would be on the screen.
  {
    step: step({
      action: 'browse',
      tool: 'mcp__playwright__browser_navigate',
      input: '{"url":"https://gigs.example.com/verify?token=abc"}',
      subject: 'https://gigs.example.com/verify?token=abc',
      check: null,
    }),
    label: 'Opened gigs.example.com/verify',
  },
])('names $label in plain words, never the call it made', ({ step, label }) => {
  expect(stepLabel(step, 'build')).toBe(label);
});
