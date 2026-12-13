import { InngestTestEngine } from '@inngest/test';
import { Inngest, NonRetriableError } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import {
  AskRefusedError,
  createWorkflowGenerationFunction,
  GoalRefusedError,
  WorkflowNotWrittenError,
} from '../../../../src/inngest/functions/workflows/generation.js';
import type { ScenarioGenerationService } from '../../../../src/modules/scenarios/service.js';
import type {
  StoredWorkflowVersion,
  WorkflowGenerationService,
} from '../../../../src/modules/workflows/service.js';
import type { WorkflowDraft } from '../../../../src/prompts/setup-generation/workflows.js';
import { readFileSync } from 'node:fs';
import { RecordNotStoredError } from '../../../../src/modules/simulation-judging/record-loading.js';
import { recordFromParts } from '../../../../src/modules/simulation-judging/record-steps.js';
import { recordEvents } from '../../../../src/modules/workflows/workflow-writing.js';
import type {
  PlannedPair,
  RunPair,
  WorkflowWritingService,
} from '../../../../src/modules/workflows/writing-service.js';
import type {
  SetupGenerationQuestion,
  SetupGenerationReply,
} from '../../../../src/ports/setup-generation.js';
import {
  spendFor,
  type SpendAttribution,
} from '../../../../src/ports/model-spend.js';
import {
  MAILER_FACT,
  MAILER_VERSION,
  mailerSnapshot,
} from '../../../support/brand-vault-snapshots.js';

// Mailer's first vault version, with every database, storage and model call
// answered here: the function's own sequence is what is under test.
const SCOPE = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};

const sendAnEmail: WorkflowDraft = {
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

function reply(json: unknown): SetupGenerationReply {
  return {
    finished: true,
    stopReason: 'end_turn',
    text: JSON.stringify(json),
    model: 'gpt-6-luna',
    requestId: 'req_test',
    usage: null,
  };
}

function setup(options: {
  readonly replies: readonly SetupGenerationReply[];
  /** Answers a question by what it asks; the queue answers the rest. */
  readonly replyTo?: (
    question: SetupGenerationQuestion,
  ) => SetupGenerationReply | undefined;
  readonly snapshot?: () => ReturnType<typeof mailerSnapshot>;
  readonly stored?: readonly StoredWorkflowVersion[];
  readonly scenarioPlan?: ScenarioGenerationService['plan'];
  readonly discoveryRegistered?: boolean;
  /** Gating versions an earlier run stored; the ones stored now are added. */
  readonly earlierGating?: readonly string[];
  /** Workflows from attempts, where discovery is registered. */
  readonly writing?: WorkflowWritingService;
  readonly isLive?: boolean;
}) {
  const questions: SetupGenerationQuestion[] = [];
  /** Which adapter each question was asked through, in order. */
  const adapters: ('drafting' | 'scenario' | 'check')[] = [];
  const queue = [...options.replies];
  /** Each unit of work the run asked its models for. */
  const spentFor: SpendAttribution[] = [];
  const modelNamed = (adapter: 'drafting' | 'scenario' | 'check') => ({
    provider: 'azure' as const,
    ask: vi.fn((question: SetupGenerationQuestion) => {
      questions.push(question);
      adapters.push(adapter);
      const next = options.replyTo?.(question) ?? queue.shift();
      if (next === undefined) throw new Error('The test gave no more replies.');
      return Promise.resolve(next);
    }),
  });
  const store = vi.fn<WorkflowGenerationService['store']>(() =>
    Promise.resolve(options.stored ?? []),
  );
  const workflows: WorkflowGenerationService = {
    isLive: () => Promise.resolve(options.isLive ?? true),
    currentVersionId: () => Promise.resolve(MAILER_VERSION),
    plan: () =>
      Promise.resolve({
        toDraft: [
          {
            productKey: 'mailer',
            capabilityKey: 'send-email',
            changedFacts: [],
          },
        ],
        undrafted: [],
      }),
    starters: () =>
      Promise.resolve([
        {
          id: '0194a1d8-2b3c-7d4e-8f50-5a5a5a5a5a5a',
          name: 'nextjs',
          displayName: 'Next.js starter',
          ref: 'main',
          frameworks: ['Next.js'],
          tags: ['TypeScript'],
          isDefault: true,
        },
      ]),
    awaitingGates: () =>
      Promise.resolve([
        ...(options.earlierGating ?? []),
        ...(options.stored ?? []).map(
          ({ workflowVersionId }) => workflowVersionId,
        ),
      ]),
    snapshot: () => Promise.resolve((options.snapshot ?? mailerSnapshot)()),
    store,
    endOnboarding: () => Promise.resolve({ kind: 'unchanged' }),
  };
  const storeScenarios = vi.fn<ScenarioGenerationService['store']>(() =>
    Promise.resolve({ stored: 0, archived: 0 }),
  );
  const planScenarios = vi.fn<ScenarioGenerationService['plan']>(
    options.scenarioPlan ??
      (() => Promise.resolve({ rows: {}, topicNames: {}, lines: [] })),
  );
  const scenarios: ScenarioGenerationService = {
    plan: planScenarios,
    store: storeScenarios,
    attemptOrderFor: () => Promise.resolve([]),
  };
  const reported: Error[] = [];
  // Each send is a real step, sent through a client whose fetch stands in for
  // Inngest's event API, as journey linking's tests do.
  const events: {
    id?: string;
    name: string;
    data: Record<string, unknown>;
  }[] = [];
  // The run's warnings, by message, as Pino writes them.
  const warnings: string[] = [];
  const inngest = new Inngest({
    id: 'generation-test',
    eventKey: 'test-event-key',
    logger: pino(
      { level: 'warn' },
      {
        write: (line: string) => {
          warnings.push((JSON.parse(line) as { msg: string }).msg);
        },
      },
    ),
    fetch: (_url: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body !== 'string')
        throw new Error('the client sent a body that is not JSON text');
      const body = JSON.parse(init.body) as typeof events;
      events.push(...body);
      return Promise.resolve(
        Response.json({
          ids: body.map((_, index) => String(index)),
          status: 200,
        }),
      );
    },
  });
  const engine = new InngestTestEngine({
    function: createWorkflowGenerationFunction(inngest, {
      workflows,
      scenarios,
      onboarding: { recordStageFailure: () => Promise.resolve() },
      modelsFor: (spend) => {
        spentFor.push(spend);
        return {
          drafting: modelNamed('drafting'),
          scenario: modelNamed('scenario'),
          askCheck: modelNamed('check'),
        };
      },
      scenarioModelId: 'claude-test',
      askCheckModelId: 'check-model',
      discoveryRegistered: options.discoveryRegistered ?? false,
      ...(options.writing === undefined ? {} : { writing: options.writing }),
      reportFailure: (error) => {
        reported.push(error);
      },
    }),
  });
  return {
    engine,
    questions,
    spentFor,
    adapters,
    store,
    storeScenarios,
    planScenarios,
    reported,
    events,
    warnings,
  };
}

function publishedBy(trigger: string) {
  return {
    name: 'brand-vault/version.published',
    data: { schemaVersion: 1, ...SCOPE, versionId: MAILER_VERSION, trigger },
  };
}

const published = publishedBy('weekly');

describe('workflow-generation', () => {
  // Fails if someone stores a draft the validator refused, stops asking
  // again with the validator's reasons (LLD §4.2), or logs the refusal
  // between steps, where every replay of the run logs it again (17 to 33
  // times a job in the 2026-11-09 local test). Fails too if someone asks
  // generation's questions through models recording against anything but
  // the workspace.
  it("asks again with the validator's reasons, stores nothing after the last retry, and logs the refusal once", async () => {
    const missing = '0194a1d8-2b3c-7d4e-8f50-ffffffffffff';
    const refused = reply({
      ...sendAnEmail,
      steps: [{ title: 'Send the email', facts: [missing] }],
    });
    const { engine, questions, spentFor, store, warnings } = setup({
      replies: [refused, refused, refused],
    });

    await engine.execute({ events: [published] });

    expect(questions).toHaveLength(3);
    expect(spentFor.length).toBeGreaterThan(0);
    expect(new Set(spentFor.map((spend) => JSON.stringify(spend)))).toEqual(
      new Set([JSON.stringify(spendFor.generation(SCOPE))]),
    );
    expect(questions[0]?.user).not.toContain('<problems>');
    expect(questions[1]?.user).toContain(
      `The fact ${missing} is not in this vault version.`,
    );
    expect(store.mock.calls[0]?.[1].accepted).toEqual([]);
    expect(
      warnings.filter(
        (msg) => msg === 'A workflow draft was rejected after its retries',
      ),
    ).toHaveLength(1);
  });

  // Fails if someone leaves a version drafted beside a person's version
  // waiting for an Admin again, or keys the setup email by the workspace,
  // which drops Research again's email for a day after the first fill's.
  it("gates every stored version, then sends the first fill's setup email keyed by its vault version", async () => {
    const { engine, store, events } = setup({
      replies: [reply(sendAnEmail)],
      stored: [
        {
          workflowId: 'w1',
          workflowVersionId: '019a0000-0000-7000-8000-000000000f11',
        },
        {
          workflowId: 'w2',
          workflowVersionId: '019a0000-0000-7000-8000-000000000f12',
        },
      ],
    });

    const { result } = await engine.execute({
      events: [publishedBy('first_fill')],
    });

    expect(result).toEqual({ kind: 'generated', versions: 2, gates: 2 });
    expect(store.mock.calls[0]?.[1].accepted).toHaveLength(1);
    expect(events.map(({ id, name, data }) => ({ id, name, data }))).toEqual([
      {
        id: 'gates-019a0000-0000-7000-8000-000000000f11',
        name: 'workflows/gates.requested',
        data: {
          schemaVersion: 1,
          ...SCOPE,
          workflowVersionId: '019a0000-0000-7000-8000-000000000f11',
        },
      },
      {
        id: 'gates-019a0000-0000-7000-8000-000000000f12',
        name: 'workflows/gates.requested',
        data: {
          schemaVersion: 1,
          ...SCOPE,
          workflowVersionId: '019a0000-0000-7000-8000-000000000f12',
        },
      },
      {
        id: `onboarding-setup-finished:${MAILER_VERSION}`,
        name: 'onboarding/setup.finished',
        data: { schemaVersion: 1, ...SCOPE },
      },
    ]);
  });

  // Fails if someone sends the setup email only when onboarding ends (an
  // Admin's Research again after Setup got none, as Buildrunner's didn't), or
  // for a run no person started.
  it.each([
    ['first_fill', true],
    ['admin', true],
    ['weekly', false],
    ['change', false],
    ['run_feedback', false],
    ['connection', false],
    ['known_good_failed', false],
    ['person', false],
  ])(
    'sends the setup email after a %s run only when a person started it',
    async (trigger, sends) => {
      const { engine, events } = setup({ replies: [reply(sendAnEmail)] });

      await engine.execute({ events: [publishedBy(trigger)] });

      expect(
        events.some(({ name }) => name === 'onboarding/setup.finished'),
      ).toBe(sends);
    },
  );

  // Fails if someone drops the email from onboarding's retry of a failed
  // first-fill generation (the first fill then never gets one), or sends it
  // for an Admin's Regenerate of one workflow.
  it.each([
    ['onboarding retry', {}, true],
    [
      'Regenerate',
      {
        workflowId: '019a0000-0000-7000-8000-0000000000d1',
        workflowVersionId: '019a0000-0000-7000-8000-000000000f31',
      },
      false,
    ],
  ])(
    'sends the setup email after a generation request from %s only for onboarding’s retry',
    async (_from, named, sends) => {
      const { engine, events } = setup({ replies: [reply(sendAnEmail)] });

      await engine.execute({
        events: [
          {
            name: 'workflows/generation.requested',
            data: { schemaVersion: 1, ...SCOPE, ...named },
          },
        ],
      });

      expect(
        events
          .filter(({ name }) => name === 'onboarding/setup.finished')
          .map(({ id, name, data }) => ({ id, name, data })),
      ).toEqual(
        sends
          ? [
              {
                id: `onboarding-setup-finished:${MAILER_VERSION}`,
                name: 'onboarding/setup.finished',
                data: { schemaVersion: 1, ...SCOPE },
              },
            ]
          : [],
      );
    },
  );

  // Fails if someone sends the gates before the scenarios are stored again:
  // a ready verdict runs the version's due scenarios at once, and there
  // would be none yet.
  it('sends no gate until the scenarios are stored', async () => {
    const { engine, events } = setup({
      replies: [reply(sendAnEmail)],
      stored: [
        {
          workflowId: 'w1',
          workflowVersionId: '019a0000-0000-7000-8000-000000000f11',
        },
      ],
      scenarioPlan: () =>
        Promise.reject(new NonRetriableError('Scenario planning failed.')),
    });

    await engine.execute({ events: [published] });

    expect(events).toEqual([]);
  });

  // Fails if someone withholds workflow asks on the first publish: every
  // created workflow must always have scenarios rather than sitting untried
  // with zero scenarios.
  it('writes workflow asks on the first publish even while discovery is registered', async () => {
    const { engine, planScenarios } = setup({
      replies: [reply(sendAnEmail)],
      discoveryRegistered: true,
    });

    await engine.execute({ events: [published] });

    expect(planScenarios.mock.calls[0]?.[2]).toEqual({ workflowAsks: true });
  });

  // Fails if someone keeps an ask the check showed gives the product away,
  // asks the writer again without saying why, drops the asks that passed in
  // the first answer, or asks a question through the other's adapter.
  it('asks the writer again for a give-away the check confirmed, and keeps what passed', async () => {
    const giveAway =
      'our pipeline keeps going red. want something that shows proof of the run';
    const fixed = 'our pipeline keeps going red and nobody can say why';
    const named = 'Set us up on Mailer so the app can send its first email.';
    const { engine, questions, adapters, storeScenarios, reported } = setup({
      replies: [reply(sendAnEmail)],
      scenarioPlan: () =>
        Promise.resolve({
          rows: {},
          topicNames: {},
          lines: [
            {
              productKey: 'mailer',
              question: {
                line: {
                  company: 'Mailer',
                  names: ['Mailer'],
                  website: 'mailer.test',
                  need: 'send email from an application',
                  category: 'email API',
                  audience: null,
                },
                situations: [],
                jobs: [],
                alternatives: [],
                slots: [
                  { id: 'a1', kind: 'standalone' },
                  { id: 'a2', kind: 'getting_started_named' },
                ],
              },
              slots: [
                {
                  id: 'a1',
                  slotKey: 'standalone:ci',
                  kind: 'not_named',
                  competitorKey: null,
                  content: null,
                },
                {
                  id: 'a2',
                  slotKey: 'getting_started:mailer:mailer.test:named',
                  kind: 'named',
                  competitorKey: null,
                  content: null,
                },
              ],
              wordingSources: [],
              check: {
                productNames: ['Mailer'],
                need: 'send email from an application',
                category: 'email API',
              },
            },
          ],
        }),
      replyTo: (question) => {
        if (question.model === 'check-model')
          return question.user.includes('shows proof')
            ? reply({ gives_away: true, words: 'shows proof' })
            : reply({ gives_away: false, words: null });
        if (question.model !== 'claude-test') return undefined;
        return question.user.includes('<problems>\n')
          ? reply({ asks: [{ slot: 'a1', text: fixed }] })
          : reply({
              asks: [
                { slot: 'a1', text: giveAway },
                { slot: 'a2', text: named },
              ],
            });
      },
    });

    await engine.execute({ events: [published] });

    const writes = questions.filter(({ model }) => model === 'claude-test');
    expect(writes).toHaveLength(2);
    expect(writes[1]?.user).toContain('"shows proof"');
    expect(writes[1]?.user).not.toContain('"a2"');
    expect(
      new Set(
        questions.flatMap(({ model }, index) =>
          model === 'check-model' ? [adapters[index]] : [],
        ),
      ),
    ).toEqual(new Set(['check']));
    expect(storeScenarios.mock.calls[0]?.[1].asks).toEqual([
      {
        slotKey: 'getting_started:mailer:mailer.test:named',
        text: named,
        sourceUrl: null,
      },
      { slotKey: 'standalone:ci', text: fixed, sourceUrl: null },
    ]);
    expect(reported).toEqual([]);
  });

  // Fails if someone reports a slot the check refused on every question
  // twice (refused, then left empty): Sentry would count each refusal twice.
  it('reports a slot the check refused on every question once', async () => {
    const giveAway =
      'our pipeline keeps going red. want something that shows proof of the run';
    const { engine, storeScenarios, reported } = setup({
      replies: [reply(sendAnEmail)],
      scenarioPlan: () =>
        Promise.resolve({
          rows: {},
          topicNames: {},
          lines: [
            {
              productKey: 'mailer',
              question: {
                line: {
                  company: 'Mailer',
                  names: ['Mailer'],
                  website: 'mailer.test',
                  need: 'send email from an application',
                  category: 'email API',
                  audience: null,
                },
                situations: [],
                jobs: [],
                alternatives: [],
                slots: [{ id: 'a1', kind: 'standalone' }],
              },
              slots: [
                {
                  id: 'a1',
                  slotKey: 'standalone:ci',
                  kind: 'not_named',
                  competitorKey: null,
                  content: null,
                },
              ],
              wordingSources: [],
              check: {
                productNames: ['Mailer'],
                need: 'send email from an application',
                category: 'email API',
              },
            },
          ],
        }),
      replyTo: (question) => {
        if (question.model === 'check-model')
          return reply({ gives_away: true, words: 'shows proof' });
        if (question.model !== 'claude-test') return undefined;
        return reply({ asks: [{ slot: 'a1', text: giveAway }] });
      },
    });

    await engine.execute({ events: [published] });

    expect(storeScenarios.mock.calls[0]?.[1].asks).toEqual([]);
    expect(
      reported.map((error) =>
        error instanceof AskRefusedError ? error.kind : error.name,
      ),
    ).toEqual(['refused_by_check']);
  });

  // Fails if someone sends gates only for the versions this run stored: a
  // run whose gate send failed for good would leave its versions without a
  // gate, and onboarding's retry, which stores nothing new, would never send it.
  it("asks for the gate of a version an earlier run stored but couldn't announce", async () => {
    const { engine, events } = setup({
      replies: [
        reply({
          ...sendAnEmail,
          steps: [
            { title: 'Send', facts: ['0194a1d8-2b3c-7d4e-8f50-ffffffffffff'] },
          ],
        }),
        reply({
          ...sendAnEmail,
          steps: [
            { title: 'Send', facts: ['0194a1d8-2b3c-7d4e-8f50-ffffffffffff'] },
          ],
        }),
        reply({
          ...sendAnEmail,
          steps: [
            { title: 'Send', facts: ['0194a1d8-2b3c-7d4e-8f50-ffffffffffff'] },
          ],
        }),
      ],
      earlierGating: ['019a0000-0000-7000-8000-000000000f21'],
    });

    await engine.execute({ events: [published] });

    expect(
      events.map(({ name, data }) => [name, data.workflowVersionId]),
    ).toEqual([
      ['workflows/gates.requested', '019a0000-0000-7000-8000-000000000f21'],
    ]);
  });
});

// JobBoard's "apply to a gig" on its API, written from D6's real attempt
// (test/fixtures/brand-discovery/attempt-records/jobboard-api-done); the
// model's answer and the writing service's database are faked.
describe('workflows from attempts', () => {
  const FIXTURE = new URL(
    '../../../fixtures/brand-discovery/attempt-records/jobboard-api-done/',
    import.meta.url,
  );
  const file = (name: string) => readFileSync(new URL(name, FIXTURE), 'utf8');
  const record = recordFromParts({
    agent: 'claude-code',
    startedAt: new Date('2026-11-21T07:05:00Z'),
    stream: file('stream.jsonl'),
    network: file('network.jsonl'),
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages: null,
    browserCommands: null,
    networkComplete: true,
    browserAddress: null,
    codexSessions: [],
  });
  const events = recordEvents(
    record,
    { hosts: ['jobboard.test'], mcpServers: [], binaries: [] },
    'api',
  );
  const apply = events.find(({ text }) =>
    text.startsWith('request POST jobboard.test/api/applications'),
  )!;
  const ATTEMPT = '01a1fcec-72a7-73dc-85a6-e483de1fe28e';
  const pair = (inUseProven: boolean): PlannedPair => ({
    productKey: 'jobboard',
    capabilityKey: 'jobboard/apply-to-a-gig',
    surface: 'api',
    workflowId: '01a1fd00-0000-7000-8000-000000000001',
    gettingStarted: false,
    jobText: 'apply to a gig',
    outcome: 'An application to an open gig was accepted by JobBoard.',
    goal: false,
    write: { kind: 'attempt', attemptId: ATTEMPT, mode: 'recording' },
    evidence: 'job',
    inUseProven,
    docsFallback: false,
    productStart: 'test_account',
  });
  function writing(
    planned: PlannedPair,
    evidence: WorkflowWritingService['evidence'],
  ) {
    const store = vi.fn<WorkflowWritingService['store']>(() =>
      Promise.resolve({ gating: [], notGated: [], archived: 0, workflows: {} }),
    );
    const storeFromRun = vi.fn<WorkflowWritingService['storeFromRun']>(() =>
      Promise.resolve({ kind: 'stored', versionId: MOVED_UP }),
    );
    const archiveJobsGone = vi.fn<WorkflowWritingService['archiveJobsGone']>(
      () => Promise.resolve({ archived: 1, asksArchived: 2 }),
    );
    return {
      store,
      storeFromRun,
      archiveJobsGone,
      service: {
        plan: () => Promise.resolve({ pairs: [planned], goals: [] }),
        moveGettingStarted: () =>
          Promise.resolve({ moved: 0, notGated: [], archived: 0 }),
        archiveJobsGone,
        evidence,
        store,
        runPlan: () => Promise.resolve({ kind: 'write', pair: runPair }),
        runEvidence: () =>
          Promise.resolve({ kind: 'evidence', events, record }),
        storeFromRun,
      } satisfies WorkflowWritingService,
    };
  }
  // Moving up: the same JobBoard record standing in for a scheduled run
  // judged done on the goal-only version in use.
  const RUN = '01a1fd00-0000-7000-8000-0000000000e1';
  const MOVED_UP = '01a1fd00-0000-7000-8000-0000000000e2';
  const runPair: RunPair = {
    workflowId: '01a1fd00-0000-7000-8000-000000000001',
    productKey: 'jobboard',
    capabilityKey: 'jobboard/apply-to-a-gig',
    surface: 'api',
    jobText: 'apply to a gig',
    outcome: 'An application to an open gig was accepted by JobBoard.',
    versionInUseId: '01a1fd00-0000-7000-8000-0000000000e3',
    productStart: 'test_account',
  };
  const movingUp = {
    name: 'workflows/generation.requested',
    data: {
      schemaVersion: 1,
      ...SCOPE,
      workflowId: runPair.workflowId,
      fromRunId: RUN,
    },
  };
  const settled = {
    name: 'brand-vault/attempts.settled',
    data: { schemaVersion: 1, ...SCOPE, versionId: MAILER_VERSION },
  };
  const answer = (doneBy: string) =>
    reply({
      title: 'Apply to a gig',
      steps: [{ title: 'Apply to the gig', event: apply.id, varies: [] }],
      done_by: doneBy,
    });
  const evidence = () =>
    Promise.resolve({
      kind: 'evidence' as const,
      mode: 'recording' as const,
      events,
      report: [],
      record,
      attemptResult: 'done' as const,
    });

  // Fails if someone stores the proof link on a draft that does not read
  // done there, or keeps its code-read signal.
  it('stores a draft that reads done on its record as proven, and one that does not with the done judgement', async () => {
    const proven = writing(pair(false), evidence);
    await setup({
      replies: [answer(apply.id)],
      writing: proven.service,
    }).engine.execute({ events: [settled] });
    expect(proven.store.mock.calls[0]?.[1].written).toMatchObject([
      { basis: 'proven', provenAttemptId: ATTEMPT },
    ]);

    const grounded = writing(pair(false), evidence);
    await setup({
      replies: [answer('none')],
      writing: grounded.service,
    }).engine.execute({ events: [settled] });
    expect(grounded.store.mock.calls[0]?.[1].written).toMatchObject([
      {
        basis: 'grounded',
        provenAttemptId: null,
        content: {
          results: [{ signals: [{ kind: 'judge', templateId: 'job_done' }] }],
        },
      },
    ]);
  });

  // Fails if someone drops the archive of workflows whose job research
  // dropped, or moves it after the mix is planned: their asks would keep
  // the running places this run's mix gives the vault's current jobs.
  it('archives workflows whose job is gone before it plans the mix', async () => {
    const run = writing(pair(false), evidence);
    const { engine, planScenarios } = setup({
      replies: [answer(apply.id)],
      writing: run.service,
    });
    await engine.execute({ events: [settled] });
    expect(run.archiveJobsGone).toHaveBeenCalledWith(SCOPE, MAILER_VERSION);
    expect(run.archiveJobsGone.mock.invocationCallOrder[0]).toBeLessThan(
      planScenarios.mock.invocationCallOrder[0] ?? 0,
    );
  });

  // Fails if someone drops the company's own name between the plan and the
  // goal writer's question: the outcome would spell it as the model guesses
  // ("AgentRail" for Agentrail).
  it('asks the goal writer with the company’s and the line’s own names', async () => {
    const named = writing(pair(false), evidence);
    const goal = {
      productKey: 'jobboard',
      capabilityKey: 'jobboard/apply-to-a-gig',
      job: 'withdraw an application',
      company: 'JobBoard',
      line: 'JobBoard: find paid work for AI agents (job board)',
      gettingStarted: false,
    };
    const { engine, questions } = setup({
      replies: [
        reply({
          title: 'Apply to a gig',
          outcome: 'An application to an open gig was accepted by JobBoard.',
          starter: 'none',
        }),
        answer(apply.id),
      ],
      writing: {
        ...named.service,
        plan: () => Promise.resolve({ pairs: [pair(false)], goals: [goal] }),
      },
    });
    await engine.execute({ events: [settled] });
    // Read after this job's own tag: the prompt's examples carry company
    // tags of their own.
    expect(JSON.stringify(questions[0])).toContain(
      '<job>withdraw an application</job>\\n<company>JobBoard</company>',
    );
  });

  // Fails if someone logs a goal our validator refused on every retry at
  // warn only, reports it on every replay of the run, or reports again each
  // pair it left without a goal.
  it('logs and reports a goal refused after its retries once', async () => {
    const refusing = writing(pair(false), evidence);
    const goal = {
      productKey: 'jobboard',
      capabilityKey: 'jobboard/apply-to-a-gig',
      job: 'withdraw an application',
      company: 'JobBoard',
      line: 'JobBoard: find paid work for AI agents (job board)',
      gettingStarted: false,
    };
    const { engine, reported, warnings } = setup({
      replies: [],
      replyTo: () => reply({ title: '', outcome: '', starter: 'none' }),
      writing: {
        ...refusing.service,
        plan: () =>
          Promise.resolve({
            pairs: [{ ...pair(false), outcome: null }],
            goals: [goal],
          }),
      },
    });
    await engine.execute({ events: [settled] });
    expect(refusing.store.mock.calls[0]?.[1].written).toEqual([]);
    expect(warnings).toContain('A workflow was not written from its attempt');
    expect(
      reported.map((error) =>
        error instanceof GoalRefusedError
          ? [error.name, error.context.productKey, error.context.capabilityKey]
          : [error.name],
      ),
    ).toEqual([['GoalRefusedError', 'jobboard', 'jobboard/apply-to-a-gig']]);
    expect(warnings).toContain('A goal was refused after its retries');
  });

  // Fails if someone lets a draft that is not proven replace a proven
  // version in use, or drops it without a word.
  it('does not store a draft that is not proven over a proven version, and says so', async () => {
    const kept = writing(pair(true), evidence);
    const { warnings, engine } = setup({
      replies: [answer('none')],
      writing: kept.service,
    });
    await engine.execute({ events: [settled] });
    expect(kept.store.mock.calls[0]?.[1].written).toEqual([]);
    expect(warnings).toContain(
      'A draft that is not proven was not stored over a proven version',
    );
  });

  // Fails if someone lets an attempt with no stored record fail the whole
  // run (its asks and every other workflow), or asks the model anyway.
  it('writes nothing for an attempt whose record was never stored, and carries on', async () => {
    const missing = writing(pair(false), () =>
      Promise.reject(new RecordNotStoredError('the attempt stored no stream')),
    );
    const { warnings, engine, questions, reported } = setup({
      replies: [],
      writing: missing.service,
    });
    const { result } = await engine.execute({ events: [settled] });
    expect(result).toMatchObject({ kind: 'generated' });
    expect(questions).toEqual([]);
    expect(missing.store.mock.calls[0]?.[1].written).toEqual([]);
    expect(warnings).toContain('A workflow was not written from its attempt');
    // Fails if someone reports it: handled by name, there is nothing to
    // write from this time.
    expect(reported).toEqual([]);
  });

  // Fails if someone reports a writer that chose no step: that is what the
  // agent's attempt offered, not a failure of ours, and each refresh would
  // report it again for every such pair.
  it('logs, and does not report, a workflow the writer chose no step for', async () => {
    const empty = writing(pair(false), evidence);
    const { warnings, engine, reported } = setup({
      replies: [reply({ title: 'Apply to a gig', steps: [], done_by: 'none' })],
      writing: empty.service,
    });
    await engine.execute({ events: [settled] });
    expect(warnings).toContain('A workflow was not written from its attempt');
    expect(reported).toEqual([]);
  });

  // Fails if someone stores a version written from a run without code
  // reading it done there (a judge's done would mark it proven), or stores
  // nothing when it does.
  it('moves up only a version that reads done by code on the run, as proven by that run', async () => {
    const moved = writing(pair(false), evidence);
    const up = setup({ replies: [answer(apply.id)], writing: moved.service });
    const { result } = await up.engine.execute({ events: [movingUp] });
    expect(result).toEqual({ kind: 'moved-up', workflowVersionId: MOVED_UP });
    expect(moved.storeFromRun.mock.calls[0]?.[1]).toMatchObject({
      runId: RUN,
      content: { writtenFrom: { kind: 'run', runId: RUN } },
    });
    expect(up.events.map(({ name }) => name)).toEqual([
      'workflows/gates.requested',
    ]);

    const judged = writing(pair(false), evidence);
    const stays = setup({ replies: [answer('none')], writing: judged.service });
    await stays.engine.execute({ events: [movingUp] });
    expect(judged.storeFromRun).not.toHaveBeenCalled();
    expect(stays.warnings).toContain(
      'A workflow was not written from a run judged done',
    );
    // Fails if someone logs it at warn only again: nobody is told.
    expect(
      stays.reported.map((error) =>
        error instanceof WorkflowNotWrittenError
          ? [error.from, error.context.runId]
          : [error.name],
      ),
    ).toEqual([['run', RUN]]);
    expect(up.reported).toEqual([]);
  });

  // Fails if someone removes the org/workspace liveness guard before LLM steps:
  // an inactive org would still invoke the drafting model and burn credits.
  it('stops cleanly without calling the LLM when the org or workspace is no longer live', async () => {
    const { engine, questions } = setup({
      replies: [],
      isLive: false,
    });
    const { result } = await engine.execute({
      events: [
        {
          name: 'brand-vault/version.published',
          data: {
            schemaVersion: 1,
            ...SCOPE,
            versionId: MAILER_VERSION,
            trigger: 'admin',
          },
        },
      ],
    });
    expect(result).toEqual({ kind: 'stopped' });
    expect(questions).toEqual([]);
  });
});
