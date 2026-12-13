import type { WorkflowContent } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  lineOfJob,
  namesToSwap,
  rewordedFor,
} from '../../../src/modules/workflows/writing-service.js';

// A getting started moved to another line is worded for it in a new
// version: its job, and its outcome and result titles with the old line's
// name swapped. Mailer's lines and the goal writer's own outcome shapes.
const content = (outcome: string) =>
  ({
    job: { text: 'get started with Mail', outcome },
    results: [{ key: 'r1', title: outcome, confirms: null, signals: [] }],
  }) as unknown as WorkflowContent;

describe('a moved getting started’s words', () => {
  // Fails if someone swaps the old name inside another word: a line named
  // "Mail" moving to "Automations" would turn "AgentMail" into
  // "AgentAutomations".
  it('swaps the old line’s name as a whole word only', () => {
    const moved = rewordedFor(
      content(
        'Mail sent a first email through AgentMail from the new account.',
      ),
      'get started with Automations',
      { from: 'Mail', to: 'Automations' },
    );
    expect([
      moved.job?.text,
      moved.job?.outcome,
      moved.results[0]?.title,
    ]).toEqual([
      'get started with Automations',
      'Automations sent a first email through AgentMail from the new account.',
      'Automations sent a first email through AgentMail from the new account.',
    ]);
  });

  // Fails if someone swaps the company's name off a line named for it ("A
  // Mailer account exists" would become "A Emails account exists"), or
  // keeps the old line's name in the outcome when the vault no longer holds
  // the line (its job still names it: "get started with Automations").
  it('swaps nothing for a line named for the company, and finds a gone line by its job', () => {
    expect(namesToSwap('Mailer', 'Mailer', 'Emails')).toBeUndefined();
    expect(
      namesToSwap(
        'Mailer',
        lineOfJob('get started with Automations'),
        'Emails',
      ),
    ).toEqual({ from: 'Automations', to: 'Emails' });
    expect(lineOfJob('apply to a gig')).toBeUndefined();
  });
});
