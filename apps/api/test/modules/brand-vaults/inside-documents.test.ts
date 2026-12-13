import type { ExploreReport } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { renderInsideDocuments } from '../../../src/modules/brand-vaults/attempts/inside-documents.js';

/**
 * What the job lister reads of an exploring attempt (explore-attempts LLD
 * §4.6). The sections are the LLD's own Mailer example words; the first
 * captured explore report (LLD 9.2, the Agentrail dev web app) replaces
 * them once it exists.
 */

const section = (
  name: string,
  line: string | null,
  canDo: ExploreReport['sections'][number]['canDo'],
  needsPlan = false,
) => ({
  name,
  url: `https://mailer.test/${name.toLowerCase().replace(/\s+/gu, '-')}`,
  line,
  purpose: `the ${name.toLowerCase()} of the account`,
  canDo,
  needsPlan,
  event: { file: 'pages' as const, seq: 7 },
});

const report = (sections: ExploreReport['sections']): ExploreReport => ({
  result: 'done',
  sections,
  tools: [],
  resources: [],
  prompts: [],
  commands: [],
  cli: null,
  notOpened: [],
  forcedFirst: null,
  stoppedReason: null,
  stoppedBy: null,
  notMadeReason: null,
  endedEvent: null,
  leftBehind: [],
});

const lines = [
  { key: 'transactional-email', name: 'Transactional email' },
  { key: 'broadcasts', name: 'Broadcasts' },
];

const mailer = report([
  section('Emails', 'Transactional email', [
    { text: 'send an email', control: 'button "Send email"' },
    { text: 'filter the log by status', control: 'menu "Status"' },
  ]),
  section('Broadcasts', ' broadcasts ', [
    { text: 'create a broadcast', control: 'button "Create broadcast"' },
  ]),
  section('Dedicated IPs', null, [], true),
]);

const render = (explored: ExploreReport) =>
  renderInsideDocuments({
    company: 'Mailer',
    lines,
    explored: [{ attemptId: 'a1', report: explored }],
  });

const textOf = (key: string, explored = mailer) => {
  const [document] = render(explored).get(key) ?? [];
  return document?.text ?? '';
};

describe('the documents the job lister reads of an exploring attempt', () => {
  // Fails if someone sends a section to a line it does not name, drops the
  // sections that name none from a line's document, or matches a line name
  // only in its exact case and spacing.
  it("gives each line its own sections and the ones placed in none, never another line's", () => {
    const email = textOf('transactional-email');
    expect(email).toContain('Section: Emails (https://mailer.test/emails)');
    expect(email).toContain('Section: Dedicated IPs');
    expect(email).not.toContain('Section: Broadcasts');
    const broadcasts = textOf('broadcasts');
    expect(broadcasts).toContain('Section: Broadcasts');
    expect(broadcasts).toContain('Section: Dedicated IPs');
    expect(broadcasts).not.toContain('Section: Emails');
  });

  // Fails if someone leaves out what the explorer saw behind a plan or did
  // not open, which the lister must not read as absent, or lists another
  // line's paid section in this line's document.
  it('says what is behind a paid plan and what was not opened', () => {
    const email = textOf('transactional-email', {
      ...mailer,
      notOpened: ['Settings › Billing'],
    });
    expect(email).toContain('Behind a paid plan: Dedicated IPs.');
    expect(email).toContain('Not opened: Settings › Billing');
    // A paid section of another line is that line's to read.
    const paidBroadcasts = textOf(
      'transactional-email',
      report([
        section('Emails', 'Transactional email', []),
        section('Broadcasts', 'Broadcasts', [], true),
      ]),
    );
    expect(paidBroadcasts).toContain('Behind a paid plan: (none).');
  });

  // Fails if someone gives a line no section reaches an empty document (its
  // lister would be called for nothing), or renders an MCP server's or a
  // CLI's map, which has no sections: jobs do not come from tool or command
  // names.
  it('gives no document to a line no section reaches, nor for a map with no sections', () => {
    const emailOnly = render(
      report([
        section('Emails', 'Transactional email', [
          { text: 'send an email', control: 'button "Send email"' },
        ]),
      ]),
    );
    expect([...emailOnly.keys()]).toEqual(['transactional-email']);
    expect(render(report([])).size).toBe(0);
  });

  // Fails if someone writes two things a person can do on one line, or
  // the control in another form: a job found inside quotes one such line
  // whole (LLD §4.6, 9.1 item 3).
  it('writes each thing a person can do on its own line, naming its control', () => {
    const email = textOf('transactional-email');
    const doing = email.split('\n').filter((line) => line.startsWith('- '));
    expect(doing).toEqual([
      '- A person can send an email, with the "Send email" button.',
      '- A person can filter the log by status, with the "Status" menu.',
    ]);
  });
});
