import { describe, expect, it } from 'vitest';

import {
  askWriterQuestion,
  readAskCheckReply,
  readAskWriterReply,
  type WriterSlot,
} from '../../../src/modules/scenarios/scenario-drafting.js';
import type { AskWriterInput } from '../../../src/prompts/setup-generation/scenarios.js';
import { mailerSnapshot } from '../../support/brand-vault-snapshots.js';

// The readers' structure on fixed replies. The fixture-driven tests on
// captured answers are added when the ask writer's check captures them.

const reply = (json: unknown) => ({
  finished: true,
  stopReason: 'end_turn',
  model: 'claude-test',
  requestId: null,
  text: JSON.stringify(json),
  usage: null,
});

const question: Omit<AskWriterInput, 'problems'> = {
  line: {
    company: 'Mailer',
    names: ['Mailer'],
    website: 'mailer.test',
    need: 'send email from an application',
    category: 'email API',
    audience: 'developers',
  },
  situations: [
    {
      id: 's1',
      text: 'password reset emails land in spam',
      wants: 'they arrive',
      wordings: [],
    },
  ],
  jobs: [],
  alternatives: [],
  slots: [
    { id: 'a1', kind: 'standalone', situation: 's1' },
    { id: 'a2', kind: 'standalone', situation: 's1' },
  ],
};

const slots: WriterSlot[] = [
  {
    id: 'a1',
    slotKey: 'standalone:spam',
    kind: 'not_named',
    competitorKey: null,
    content: undefined,
  },
  {
    id: 'a2',
    slotKey: 'standalone:receipts',
    kind: 'not_named',
    competitorKey: null,
    content: undefined,
  },
];

const context = {
  question: { ...question, problems: [] },
  slots,
  snapshot: mailerSnapshot(),
  productKey: 'mailer',
  wordingSources: new Map<string, string | null>(),
};

describe('readAskWriterReply', () => {
  it('turns a slot left without an ask into a problem, and keeps the asks that passed', () => {
    // Fails if someone drops the missing-slot check: the slot would stay
    // empty with nothing asked again.
    const outcome = readAskWriterReply(
      reply({
        asks: [
          {
            slot: 'a1',
            text: 'password reset emails from our app keep landing in spam',
          },
        ],
      }),
      context,
    );
    expect(outcome.asks.map(({ slotKey }) => slotKey)).toEqual([
      'standalone:spam',
    ]);
    expect(outcome.problems).toEqual([
      'Slot a2 has no ask. Write exactly one for it.',
    ]);
  });
});

describe('askWriterQuestion', () => {
  it('leaves `wording` out of the schema when the call has no wording', () => {
    // Fails if someone sends an empty closed set, which no provider takes as
    // a schema.
    const schema = askWriterQuestion(
      { ...question, problems: [] },
      'claude-test',
    ).schema as {
      properties: {
        asks: { items: { properties: Record<string, unknown> } };
      };
    };
    expect(Object.keys(schema.properties.asks.items.properties)).toEqual([
      'slot',
      'text',
    ]);
  });
});

describe('readAskCheckReply', () => {
  const ask =
    'our pipeline keeps going red and nobody can say why. i want something that shows proof of what happened';

  it('keeps an ask whose "yes" points at words the ask does not hold', () => {
    // Fails if someone refuses on any "yes": a check would refuse for
    // something it cannot point at.
    expect(
      readAskCheckReply(
        reply({ gives_away: true, words: 'a branded dashboard' }),
        ask,
      ),
    ).toEqual({ kind: 'words_not_found', words: 'a branded dashboard' });
  });

  it('confirms a give-away whose words are in the ask', () => {
    // Fails if someone keeps a confirmed give-away (it would be stored and run).
    expect(
      readAskCheckReply(
        reply({ gives_away: true, words: 'Shows  proof' }),
        ask,
      ),
    ).toEqual({ kind: 'gives_away', words: 'Shows  proof' });
  });
});
