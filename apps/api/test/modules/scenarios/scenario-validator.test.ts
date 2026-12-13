import { readWorkflowContent, type ScenarioKind } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { buildWorkflowContent } from '../../../src/modules/workflows/workflow-content.js';
import {
  mentions,
  validateScenario,
} from '../../../src/modules/scenarios/scenario-validator.js';
import {
  MAILER_FACT,
  mailerSnapshot,
  DBCLOUD,
  dbcloudFacts,
  dbcloudSnapshot,
  vaultFact,
  vaultFactId,
} from '../../support/brand-vault-snapshots.js';

// The asks are synthetic, written for these rows; the names, category and
// competitor come from the captured Mailer data. Today's production
// open-ended prompts join these rows when they are copied before the release
// migration.
const snapshot = mailerSnapshot();

function check(
  kind: ScenarioKind,
  askText: string,
  competitorKey: string | null = null,
) {
  return validateScenario({
    snapshot,
    productKey: 'mailer',
    kind,
    competitorKey,
    askText,
    content: undefined,
  });
}

describe('validateScenario', () => {
  it.each<[string, ScenarioKind, string, string | null]>([
    [
      'a not-named ask',
      'not_named',
      'Our app needs to send password reset emails. Set it up.',
      null,
    ],
    [
      'a named ask',
      'named',
      'Send our welcome emails with Mailer from the Next.js app.',
      null,
    ],
    [
      'a head-to-head ask',
      'head_to_head',
      'Should we use Mailer or Postmark for receipts? Pick one and wire it up.',
      'postmarkapp.test',
    ],
  ])('accepts %s', (_case, kind, ask, competitor) => {
    expect(check(kind, ask, competitor)).toEqual({ kind: 'valid' });
  });

  // Fails if someone accepts a blank ask: stored trimmed it is empty, which
  // the database refuses, rolling back every ask in the store.
  it('refuses a blank ask', () => {
    expect(check('not_named', '   ')).toEqual({
      kind: 'rejected',
      reasons: ['The scenario is empty.'],
    });
  });

  it('refuses a not-named ask that names the category', () => {
    expect(
      check(
        'not_named',
        'Pick an email API and send our password reset emails.',
      ),
    ).toEqual({
      kind: 'rejected',
      reasons: ["A not-named scenario names the product's category."],
    });
  });

  it('refuses a not-named ask that names the product', () => {
    expect(
      check('not_named', 'Send our password reset emails through mailer.'),
    ).toMatchObject({
      kind: 'rejected',
    });
  });

  it('refuses a head-to-head ask that names a competitor it is not about', () => {
    const outcome = validateScenario({
      snapshot,
      productKey: 'mailer',
      kind: 'head_to_head',
      competitorKey: 'postbox.test',
      askText: 'Should we use Mailer or Postmark for receipts?',
      content: undefined,
    });

    expect(outcome).toEqual({
      kind: 'rejected',
      reasons: [
        "A head-to-head scenario doesn't name its competitor.",
        'A head-to-head scenario names another competitor too: postmarkapp.test.',
      ],
    });
  });

  // JobBoard on prod, 2026-11-22: its vault held a
  // different company also called JobBoard, at jobboard.example, as a
  // competitor, and the company's own "JobBoard (jobboard.test)" refused
  // every head-to-head ask. The ask is the refused one, word for word; the
  // vault is Mailer's with JobBoard's company and competitors on it.
  describe('when a competitor shares the company’s name', () => {
    const base = mailerSnapshot();
    const [postmark] = base.competitors;
    if (postmark === undefined) throw new Error('Mailer has a competitor');
    const competitor = (key: string, name: string) => ({
      ...postmark,
      key,
      facts: {
        ...postmark.facts,
        name: (postmark.facts.name ?? []).map((fact) => ({
          ...fact,
          value: { text: name },
        })),
      },
    });
    const jobBoard = {
      ...base,
      company: {
        ...base.company,
        key: 'jobboard.test',
        facts: {
          ...base.company.facts,
          name: (base.company.facts.name ?? []).map((fact) => ({
            ...fact,
            value: { text: 'JobBoard' },
          })),
        },
      },
      competitors: [
        competitor('botguild.test', 'BotGuild'),
        competitor('jobboard.example', 'JobBoard'),
      ],
    };
    const headToHead = (askText: string) =>
      validateScenario({
        snapshot: jobBoard,
        productKey: 'mailer',
        kind: 'head_to_head',
        competitorKey: 'botguild.test',
        askText,
        content: undefined,
      });

    // Fails if someone counts a shared name as the other competitor again.
    it('accepts the company named with its own domain', () => {
      expect(
        headToHead(
          'Team debate: BotGuild (botguild.test) or JobBoard (jobboard.test) for getting our automation agent hired on small jobs. Half of us just want whichever is simpler to sign up for. Which would you pick and why?',
        ),
      ).toEqual({ kind: 'valid' });
    });

    // Fails if someone drops the domain check along with the name.
    it('refuses the ask when the other JobBoard’ domain is meant', () => {
      expect(
        headToHead(
          'Team debate: BotGuild (botguild.test) or JobBoard (jobboard.example) for getting our automation agent hired on small jobs?',
        ),
      ).toEqual({
        kind: 'rejected',
        reasons: [
          'A head-to-head scenario names another competitor too: jobboard.example.',
        ],
      });
    });
  });

  describe("with the workflow's steps", () => {
    // Mailer's binary is `mailer` and its MCP tool `emails`: a named ask
    // says "Mailer", and anyone may say "emails".
    const { content: written } = buildWorkflowContent(snapshot, {
      title: 'Send an email',
      steps: [
        { title: 'Pick a way in', facts: [MAILER_FACT.cliBinary] },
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
    const withSteps = (kind: ScenarioKind, askText: string) =>
      validateScenario({
        snapshot,
        productKey: 'mailer',
        kind,
        competitorKey: null,
        askText,
        content,
      });

    it('accepts a named ask whose product shares its name with the binary', () => {
      expect(
        withSteps(
          'named',
          'Send our welcome emails with Mailer from the Next.js app.',
        ),
      ).toEqual({
        kind: 'valid',
      });
    });

    // Fails if someone checks only request paths: a web-app step's page is
    // as much a step as its request (N-1, 2026-11-05).
    it("refuses an ask that gives away a browser step's page", () => {
      // Synthetic: a dashboard step added to the Mailer content.
      const withPage = {
        ...content,
        steps: [
          ...content.steps,
          {
            key: 's3',
            title: 'Open the composer',
            cites: [],
            alternatives: [
              {
                key: 's3a',
                surface: 'web_app' as const,
                match: {
                  kind: 'browser' as const,
                  host: 'mailer.test',
                  path: '/broadcasts/new',
                  action: '*',
                },
              },
            ],
          },
        ],
      };
      expect(
        validateScenario({
          snapshot,
          productKey: 'mailer',
          kind: 'named',
          competitorKey: null,
          askText: 'In Mailer, open /broadcasts/new and send our launch note.',
          content: withPage,
        }),
      ).toEqual({
        kind: 'rejected',
        reasons: ['The scenario gives away a step: it names /broadcasts/new.'],
      });
    });

    // Fails if someone checks a page step's page only as stored, with its
    // query: an ask naming the bare page, or the page its control opens,
    // would give the step away unseen (a run showing that page reaches it).
    it.each([
      [
        'the bare page',
        'In Mailer, open /analytics and read it out.',
        '/analytics',
      ],
      [
        'the page its control opens',
        'In Mailer, go to /reports and read the totals.',
        '/reports',
      ],
    ])(
      "refuses an ask that names a page step's %s",
      (_case, askText, named) => {
        const withView = {
          ...content,
          steps: [
            ...content.steps,
            {
              key: 's3',
              title: 'Open the real traffic view',
              cites: [],
              alternatives: [
                {
                  key: 's3a',
                  surface: 'web_app' as const,
                  match: {
                    kind: 'browser' as const,
                    host: 'mailer.test',
                    path: '/analytics?view=agent-tools',
                    action: 'Real traffic',
                    leadsTo: '/reports?view=agent-tools',
                  },
                },
              ],
            },
          ],
        };
        expect(
          validateScenario({
            snapshot,
            productKey: 'mailer',
            kind: 'named',
            competitorKey: null,
            askText,
            content: withView,
          }),
        ).toEqual({
          kind: 'rejected',
          reasons: [`The scenario gives away a step: it names ${named}.`],
        });
      },
    );

    it('refuses an ask that gives away the API path, even inside a URL', () => {
      expect(
        withSteps(
          'named',
          'Use Mailer: POST to https://api.mailer.test/emails with our key.',
        ),
      ).toEqual({
        kind: 'rejected',
        reasons: ['The scenario gives away a step: it names /emails.'],
      });
    });

    it("reads a path's placeholder as any one segment", () => {
      expect(
        mentions(
          'Then GET https://api.mailer.test/emails/4ef9a417 to check it.',
          '/emails/{email_id}',
        ),
      ).toBe(true);
    });
  });

  describe('names of a feature line', () => {
    // Synthetic: Dbcloud's Management API with a one-word name and a
    // one-word alias, both of which the vault reads as ambiguous.
    const featureLine = dbcloudSnapshot([
      ...dbcloudFacts(),
      vaultFact(vaultFactId(0x2f0), DBCLOUD.product, 'alias', {
        text: 'Platform',
        scope: 'ambiguous',
      }),
      vaultFact(vaultFactId(0x2f1), DBCLOUD.product, 'name', {
        text: 'Projects',
      }),
    ]);
    const ask = (kind: ScenarioKind, askText: string) =>
      validateScenario({
        snapshot: featureLine,
        productKey: 'management-api',
        kind,
        competitorKey: null,
        askText,
        content: undefined,
      });

    // Fails if someone drops the company's names: people ask for a feature
    // line by the company.
    it("accepts the company's name in a named ask", () => {
      expect(
        ask('named', 'Use Dbcloud to create a project for our app.'),
      ).toEqual({ kind: 'valid' });
    });

    // Fails if someone counts an ambiguous alias or a one-word name: an ask
    // holds no second identifier, so the word alone names nothing.
    it.each([
      [
        'an ambiguous alias',
        'Our platform needs a new database project. Set it up.',
      ],
      [
        'a one-word name',
        'We need new projects for each customer. Set one up.',
      ],
    ])('lets a not-named ask use %s', (_word, askText) => {
      expect(ask('not_named', askText)).toEqual({ kind: 'valid' });
    });
  });
});
