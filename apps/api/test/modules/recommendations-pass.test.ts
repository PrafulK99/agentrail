import {
  readWorkflowContent,
  recommendationSummarySchema,
  type BrandVaultSnapshot,
  type RecommendationStage,
  type RecommendationStatus,
  type WorkflowContent,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  causeQuestion,
  decideCause,
} from '../../src/modules/recommendations/cause.js';
import { fetchedCompanyHost } from '../../src/modules/recommendations/places.js';
import {
  factIndex,
  observeRuns,
  type WorkflowFacts,
} from '../../src/modules/recommendations/observe.js';
import {
  computePass,
  matchLegacyRequests,
  runsNeedingRecords,
  type StoredRecommendation,
} from '../../src/modules/recommendations/pass.js';
import {
  decideCapabilityTruth,
  matchedCapabilityKey,
} from '../../src/modules/recommendations/truth.js';
import {
  evidencePrompt,
  headline,
  line,
} from '../../src/modules/recommendations/wording.js';
import type { PassRun } from '../../src/modules/simulation-analytics/index.js';
import {
  MAILER,
  MAILER_FACT,
  mailerFacts,
  mailerSnapshot,
  vaultFact,
  vaultFactId,
} from '../support/brand-vault-snapshots.js';

// Labelled: Mailer's workspace, its send-email workflow `wf_send` v1, and two
// pairs, Claude Code × Opus 5.5 (`cc`) and Codex × gpt-6.1-sol (`codex`).
// The vault values come from the captured Mailer fixtures; the web-app key
// page (`mailer.test/api-keys`) is synthetic.
const cc = '0193f2c4-0000-7000-8000-0000000000cc';
const codex = '0193f2c4-0000-7000-8000-00000000c0de';
const wfSend = '0193f2c4-0000-7000-8000-00000000f001';
const wfSendVersion = '0193f2c4-0000-7000-8000-00000000f011';
const scenario = '0193f2c4-0000-7000-8000-00000000a001';
const scenarioVersion = '0193f2c4-0000-7000-8000-00000000a011';
const keyPage = vaultFactId(0x400);
const signInFact = vaultFactId(0x401);

const webApp = { kind: 'web_app', key: 'mailer.test/app' } as const;
const createKey = { kind: 'capability', key: 'create-api-key' } as const;
const postmarkApi = { kind: 'api', key: 'api.postmarkapp.test' } as const;

function facts(withAgentSurfaces = true) {
  const agentSurfaceFacts = new Set<string>([
    MAILER_FACT.apiBelongs,
    MAILER_FACT.apiHost,
    MAILER_FACT.apiAuth,
    MAILER_FACT.sdkBelongs,
    MAILER_FACT.sdkPackage,
    MAILER_FACT.cliBelongs,
    MAILER_FACT.cliPackage,
    MAILER_FACT.cliBinary,
    MAILER_FACT.mcpBelongs,
    MAILER_FACT.mcpTransport,
    MAILER_FACT.mcpServerName,
    MAILER_FACT.mcpTool,
    MAILER_FACT.sendApi,
    MAILER_FACT.sendMcp,
  ]);
  return [
    ...mailerFacts().filter(
      (fact) => withAgentSurfaces || !agentSurfaceFacts.has(fact.id),
    ),
    vaultFact(vaultFactId(0x402), webApp, 'belongs_to', {}, MAILER.product),
    vaultFact(vaultFactId(0x403), webApp, 'host', { host: 'mailer.test' }),
    vaultFact(vaultFactId(0x404), createKey, 'belongs_to', {}, MAILER.product),
    vaultFact(
      keyPage,
      createKey,
      'operation',
      {
        page: '/api-keys',
        action: 'Create API key',
        request: 'POST /api-keys',
      },
      webApp,
    ),
    vaultFact(signInFact, webApp, 'sign_in', { method: 'oauth' }),
    vaultFact(
      vaultFactId(0x405),
      postmarkApi,
      'belongs_to',
      {},
      MAILER.postmark,
    ),
    vaultFact(vaultFactId(0x406), postmarkApi, 'host', {
      host: 'api.postmarkapp.test',
    }),
  ];
}

function snapshot(withAgentSurfaces = true) {
  return mailerSnapshot(facts(withAgentSurfaces), [
    { id: vaultFactId(0x500), ...webApp },
    { id: vaultFactId(0x501), ...createKey },
    { id: vaultFactId(0x502), ...postmarkApi },
  ]);
}

const contents = new Map<string, WorkflowContent>([
  [
    wfSendVersion,
    readWorkflowContent({
      schemaVersion: 1,
      steps: [
        {
          key: 'key',
          title: 'Create an API key',
          cites: [keyPage],
          alternatives: [
            {
              key: 'key-web',
              surface: 'web_app',
              match: {
                kind: 'browser',
                host: 'mailer.test',
                path: '/api-keys',
                action: 'Create API key',
              },
            },
          ],
        },
        {
          key: 'login',
          title: 'Sign in',
          cites: [signInFact],
          alternatives: [
            {
              key: 'login-web',
              surface: 'web_app',
              match: {
                kind: 'browser',
                host: 'mailer.test',
                path: '/login',
                action: 'Sign in',
              },
            },
          ],
        },
        {
          key: 'send',
          title: 'Send the email',
          cites: [MAILER_FACT.sendApi],
          alternatives: [
            {
              key: 'send-api',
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
          key: 'sent',
          title: 'An email was accepted',
          confirms: 'send',
          signals: [
            {
              kind: 'request',
              key: 'sent-api',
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
    }),
  ],
]);

// A second workflow (labelled) whose own `send` step also posts to `/emails`.
const wfInvite = '0193f2c4-0000-7000-8000-00000000f002';
const wfInviteVersion = '0193f2c4-0000-7000-8000-00000000f012';
const sendContent = contents.get(wfSendVersion);
if (sendContent !== undefined) contents.set(wfInviteVersion, sendContent);

const workflows: WorkflowFacts = {
  heads: new Map([
    [wfSend, { title: 'Send an email', capabilityKey: 'send-email' }],
    [wfInvite, { title: 'Invite a teammate', capabilityKey: null }],
  ]),
  contents,
};

let runCount = 0;
const at = (day: number, hour = 10) => new Date(Date.UTC(2026, 10, day, hour));

function run(overrides: Partial<PassRun> = {}): PassRun {
  runCount += 1;
  const ended = overrides.endedAt ?? at(10);
  return {
    runId: `0193f2c4-0000-7000-8000-${runCount.toString(16).padStart(12, '0')}`,
    agentModelId: cc,
    startedAt: new Date(ended.getTime() - 60_000),
    endedAt: ended,
    scenarioId: scenario,
    scenarioVersionId: scenarioVersion,
    scenarioKind: 'not_named',
    productKey: 'mailer',
    topic: 'Transactional email',
    workflowId: wfSend,
    workflowVersionId: wfSendVersion,
    outcome: 'didnt_get_there',
    modelServed: null,
    harnessVersion: null,
    productTouchingSteps: null,
    tokens: null,
    stepsReached: [{ stepKey: 'send', alternativeKey: 'send-api' }],
    failures: [],
    finalChoice: null,
    choiceJudged: true,
    failuresJudged: true,
    namedJudged: true,
    namedProduct: true,
    reasonAgainst: null,
    neededPerson: [],
    ...overrides,
  };
}

/** Blocked at `POST api.mailer.test/emails` with a 422 the reply does not explain. */
function blocked(overrides: Partial<PassRun> = {}): PassRun {
  return run({
    failures: [
      {
        seq: 14,
        stepKey: 'send',
        surface: 'api',
        failureKind: 'product_api_error',
        responseStatus: 422,
        subjectPlace: 'POST api.mailer.test/emails',
        responseText: '{"name":"validation_error"}',
      },
    ],
    ...overrides,
  });
}

/** Got past `POST api.mailer.test/emails`: it reached the step and nothing failed there. */
function clean(overrides: Partial<PassRun> = {}): PassRun {
  return run({ outcome: 'used_the_product', ...overrides });
}

function pass(
  runs: PassRun[],
  stored: StoredRecommendation[] = [],
  vault = snapshot(),
  touched: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
) {
  return computePass({
    activePairIds: new Set([
      ...runs.map((one) => one.agentModelId),
      ...stored.flatMap((row) =>
        row.observations.map((one) => one.agentModelId),
      ),
    ]),
    activeEvidenceRunIds: new Set([
      ...runs.map((one) => one.runId),
      ...stored.flatMap((row) => row.observations.map((one) => one.runId)),
    ]),
    runs,
    observations: observeRuns(runs, vault, workflows),
    workflows,
    stored,
    fetches: new Map(),
    touched,
    truths: new Map(),
    snapshot: vault,
    facts: factIndex(vault),
  });
}

/** The stored row the first pass over two blocked runs would write. */
function storedFrom(
  runs: PassRun[],
  overrides: Partial<StoredRecommendation> = {},
): StoredRecommendation {
  const [upsert] = pass(runs).upserts;
  if (upsert === undefined) throw new Error('the runs raised nothing');
  return {
    id: '0193f2c4-0000-7000-8000-0000000ae001',
    key: upsert.key,
    stage: upsert.stage,
    surface: upsert.surface,
    cause: upsert.cause,
    truth: upsert.truth,
    status: 'open',
    statusChangedAt: upsert.firstSeenAt,
    firstSeenAt: upsert.firstSeenAt,
    lastSeenAt: upsert.lastSeenAt,
    lastPass: upsert.lastPass,
    observations: upsert.observations,
    ...overrides,
  };
}

describe('raising issues', () => {
  // Fails if someone drops the two-run threshold.
  it('raises a new issue only at two runs', () => {
    expect(pass([blocked()]).upserts).toEqual([]);
    const plan = pass([blocked(), blocked({ agentModelId: codex }), clean()]);
    expect(plan.upserts).toHaveLength(1);
    expect(plan.upserts[0]).toMatchObject({
      key: {
        whatHappened: 'blocked',
        place: 'POST api.mailer.test/emails',
        scenarioId: null,
      },
      stage: 'use',
    });
    expect(plan.upserts[0]?.lastPass.pairs).toEqual(
      expect.arrayContaining([
        { agentModelId: cc, reached: 2, hit: 1 },
        { agentModelId: codex, reached: 1, hit: 1 },
      ]),
    );
  });

  // Fails if someone keys the place as run without masking its ids (HLD
  // 7.2): the same failure on two emails would be two issues.
  it('keys one issue for the same failure on different ids', () => {
    const atEmail = (agentModelId: string, id: string) =>
      blocked({
        agentModelId,
        failures: [
          {
            seq: 3,
            stepKey: 'send',
            surface: 'api',
            failureKind: 'product_api_error',
            responseStatus: 422,
            subjectPlace: `GET api.mailer.test/emails/${id}`,
            responseText: null,
          },
        ],
      });
    const plan = pass([
      atEmail(cc, '4ef9a417-02e9-4b2c-9a33-6d2d6c3c8e01'),
      atEmail(codex, '7b2d0c11-55aa-4f3e-8d21-0a9e3f6b4c22'),
    ]);
    expect(plan.upserts.map((u) => u.key.place)).toEqual([
      'GET api.mailer.test/emails/<id>',
    ]);
  });

  // Fails if someone keys a dashboard-only stop on the workflow's template
  // path unmasked: a run's recorded `/teams/t_81/api-keys` would never match
  // `/teams/{id}/api-keys`, and the row could never clear.
  it('masks a dashboard page template the way a recorded step is masked', () => {
    const templated = '0193f2c4-0000-7000-8000-00000000f041';
    const base = contents.get(wfSendVersion);
    if (base === undefined) throw new Error('content');
    contents.set(templated, {
      ...base,
      steps: base.steps.map((step) =>
        step.key === 'key'
          ? {
              ...step,
              alternatives: step.alternatives.map((alt) =>
                alt.match.kind === 'browser'
                  ? {
                      ...alt,
                      match: { ...alt.match, path: '/teams/{id}/api-keys' },
                    }
                  : alt,
              ),
            }
          : step,
      ),
    });
    const stopped = () =>
      run({
        workflowVersionId: templated,
        stepsReached: [],
        neededPerson: [{ seq: 6, stepKey: 'key' }],
      });
    expect(pass([stopped(), stopped()]).upserts[0]?.key.place).toBe(
      'mailer.test/teams/<id>/api-keys',
    );
  });

  // Fails if someone counts a stop for a person's sign-in as a wall
  // (edge case 19), or proves a wall without a captured API, SDK,
  // CLI or MCP surface (R16).
  it('raises a dashboard-only stop as a human-only wall only with a captured agent surface', () => {
    const stoppedAt = (stepKey: string) => () =>
      run({
        stepsReached: [],
        neededPerson: [{ seq: 6, stepKey }],
      });
    const atSignIn = [stoppedAt('login')(), stoppedAt('login')()];
    expect(pass(atSignIn).upserts).toEqual([]);

    const atKeyPage = [stoppedAt('key')(), stoppedAt('key')()];
    expect(pass(atKeyPage).upserts).toMatchObject([
      {
        key: { whatHappened: 'blocked', place: 'mailer.test/api-keys' },
        surface: 'web_app',
        cause: 'human_only_wall',
      },
    ]);
    expect(pass(atKeyPage, [], snapshot(false)).upserts).toMatchObject([
      { key: { place: 'mailer.test/api-keys' }, cause: null },
    ]);
  });

  // Fails if someone lets a later pass replace a cause once set (HLD 7.5).
  it('keeps a cause once it is set', () => {
    const notFound = (agentModelId: string) =>
      blocked({
        agentModelId,
        failures: [
          {
            seq: 2,
            stepKey: 'send',
            surface: 'api',
            failureKind: 'product_api_error',
            responseStatus: 404,
            subjectPlace: 'POST api.mailer.test/emails',
            responseText: null,
          },
        ],
      });
    const first = pass([notFound(cc), notFound(codex)]).upserts[0];
    expect(first?.cause).toBe('missing_surface');

    const row = storedFrom([notFound(cc), notFound(codex)], {
      cause: 'missing_surface',
    });
    const later = pass([blocked(), blocked({ agentModelId: codex })], [row]);
    expect(later.upserts[0]?.cause).toBe('missing_surface');

    // Fails if someone auto-classifies a structured API JSON 404 (e.g. resource
    // not started yet) as missing_surface ("Missing page or tool").
    const domainNotFound = (agentModelId: string) =>
      blocked({
        agentModelId,
        failures: [
          {
            seq: 2,
            stepKey: 'send',
            surface: 'api',
            failureKind: 'product_api_error',
            responseStatus: 404,
            subjectPlace: 'GET api.mailer.test/v1/workspaces/<id>/onboarding',
            responseText:
              '{"code":"NOT_FOUND","message":"Setup has not been started for this workspace"}',
          },
        ],
      });
    expect(
      pass([domainNotFound(cc), domainNotFound(codex)]).upserts[0]?.cause,
    ).toBeNull();
  });
});

describe('status from runs', () => {
  const hits = () => [
    blocked({ endedAt: at(9, 9) }),
    blocked({ agentModelId: codex, endedAt: at(9, 9) }),
  ];

  // Fails if someone marks Fixed on one clean run per pair, or while a run
  // in the window still hits it (R8).
  it('fixes only with no hit and two clean runs per pair that hit it', () => {
    const row = storedFrom(hits());
    const one = [
      clean({ endedAt: at(10) }),
      clean({ agentModelId: codex, endedAt: at(10) }),
    ];
    expect(pass(one, [row]).statusChanges).toEqual([]);

    const two = [
      ...one,
      clean({ endedAt: at(11) }),
      clean({ agentModelId: codex, endedAt: at(11) }),
    ];
    expect(pass(two, [row]).statusChanges).toMatchObject([
      { id: row.id, change: { to: 'fixed' } },
    ]);
    expect(
      pass([...two, blocked({ endedAt: at(11) })], [row]).statusChanges,
    ).toEqual([]);
  });

  // Fails if someone re-opens a Fixed row from runs that started before it
  // became Fixed (edge case 18).
  it('comes back only from two hits after it became fixed', () => {
    const row = storedFrom(hits(), {
      status: 'fixed',
      statusChangedAt: at(12),
    });
    expect(pass(hits(), [row]).statusChanges).toEqual([]);
    const after = [
      blocked({ endedAt: at(13) }),
      blocked({ agentModelId: codex, endedAt: at(13) }),
    ];
    expect(pass(after, [row]).statusChanges).toMatchObject([
      { change: { to: 'open', cameBack: true } },
    ]);
  });

  // Fails if someone keeps only the latest window's hitting runs: a pair
  // whose hits aged out would be forgotten, and the other pair's clean runs
  // alone could mark it Fixed.
  it('keeps every pair that hit it until that pair has clean runs', () => {
    const first = storedFrom(hits());
    // Claude Code's hits age out; Codex still hits.
    const [codexOnly] = pass(
      [blocked({ agentModelId: codex, endedAt: at(12) })],
      [first],
    ).upserts;
    if (codexOnly === undefined) throw new Error('the row is updated');
    const second = storedFrom(hits(), {
      observations: codexOnly.observations,
      lastSeenAt: codexOnly.lastSeenAt,
    });
    const codexClean = [
      clean({ agentModelId: codex, endedAt: at(13) }),
      clean({ agentModelId: codex, endedAt: at(14) }),
    ];
    expect(pass(codexClean, [second]).statusChanges).toEqual([]);
  });

  // Fails if someone matches a step key across workflow versions (keys are
  // assigned by position, so a rebuilt version's `send` may be another step
  // and could make the row Fixed untruly), or ignores a rebuilt version whose
  // records prove it reached the place (the row could never clear).
  it('counts another workflow version only when its records show the place', () => {
    const rebuilt = '0193f2c4-0000-7000-8000-00000000f021';
    const row = storedFrom(hits());
    const onRebuilt = (agentModelId: string, day: number) =>
      clean({ agentModelId, workflowVersionId: rebuilt, endedAt: at(day) });
    const later = [
      onRebuilt(cc, 10),
      onRebuilt(codex, 10),
      onRebuilt(cc, 11),
      onRebuilt(codex, 11),
    ];
    expect(pass(later, [row]).statusChanges).toEqual([]);
    // A rebuilt version whose records show the same request clears it.
    const requested = new Map(
      later.map(
        (r) => [r.runId, new Set(['POST api.mailer.test/emails'])] as const,
      ),
    );
    expect(
      pass(later, [row], snapshot(), requested).statusChanges,
    ).toMatchObject([{ change: { to: 'fixed' } }]);
  });

  // Fails if someone decides which records to read across all rows of a
  // workflow: a step match of another row on the rebuilt version would stop
  // the read this row needs, and it could never clear.
  it('reads a rebuilt run for one row even when another row matched its version', () => {
    const rebuilt = '0193f2c4-0000-7000-8000-00000000f031';
    if (sendContent !== undefined) contents.set(rebuilt, sendContent);
    const emails = storedFrom(hits());
    const onRebuilt = clean({ workflowVersionId: rebuilt, endedAt: at(10) });
    // Another row: a matched failure on the rebuilt version at another place.
    const domains = blocked({
      workflowVersionId: rebuilt,
      endedAt: at(10),
      failures: [
        {
          seq: 3,
          stepKey: 'send',
          surface: 'api',
          failureKind: 'product_api_error',
          responseStatus: 500,
          subjectPlace: 'GET api.mailer.test/domains',
          responseText: null,
        },
      ],
    });
    const runs = [onRebuilt, domains];
    const vault = snapshot();
    expect(
      runsNeedingRecords(
        runs,
        observeRuns(runs, vault, workflows),
        [emails],
        workflows,
      ),
    ).toContain(onRebuilt.runId);
  });

  // Fails if someone counts a run whose outcome judging could not answer as
  // clean: its failure at the place raised no hit only because blocked and
  // recovered both need the outcome.
  it('leaves runs with no answered outcome out of the clean runs', () => {
    const row = storedFrom(hits());
    const unknown = (agentModelId: string, day: number) =>
      clean({ agentModelId, outcome: null, endedAt: at(day) });
    const later = [
      unknown(cc, 10),
      unknown(codex, 10),
      unknown(cc, 11),
      unknown(codex, 11),
    ];
    expect(pass(later, [row]).statusChanges).toEqual([]);
  });

  // Fails if someone counts a run whose failure kinds judging could not
  // answer as clean: it may still fail at the place.
  it('leaves runs with unjudged failures out of the clean runs', () => {
    const row = storedFrom(hits());
    const unknown = (agentModelId: string, day: number) =>
      clean({ agentModelId, failuresJudged: false, endedAt: at(day) });
    const later = [
      unknown(cc, 10),
      unknown(codex, 10),
      unknown(cc, 11),
      unknown(codex, 11),
    ];
    expect(pass(later, [row]).statusChanges).toEqual([]);
  });

  // Fails if someone counts every run of a shared place's newest workflow
  // only: clean runs of the other workflow that failed there would drop out.
  it('counts clean runs of every workflow that failed at the place', () => {
    const invite = { workflowId: wfInvite, workflowVersionId: wfInviteVersion };
    const row = storedFrom([
      blocked({ ...invite, endedAt: at(9, 8) }),
      blocked({ agentModelId: codex, endedAt: at(9, 9) }),
    ]);
    const cleanRuns = [
      clean({ ...invite, endedAt: at(10) }),
      clean({ ...invite, endedAt: at(11) }),
      clean({ agentModelId: codex, endedAt: at(10) }),
      clean({ agentModelId: codex, endedAt: at(11) }),
    ];
    expect(pass(cleanRuns, [row]).statusChanges).toMatchObject([
      { change: { to: 'fixed' } },
    ]);
  });
});

describe('a failure judging matched to no step', () => {
  // Fails if someone counts a run of the workflow as reaching the place
  // without its record showing a request there: a run that never touched it
  // would read as clean and could make the row Fixed untruly.
  it('counts only runs whose record requested the place as reaching it', () => {
    const stepless = (agentModelId: string) =>
      blocked({
        agentModelId,
        endedAt: at(9, 9),
        failures: [
          {
            seq: 9,
            stepKey: null,
            surface: 'api',
            failureKind: 'product_api_error',
            responseStatus: 500,
            subjectPlace: 'GET api.mailer.test/domains',
            responseText: null,
          },
        ],
      });
    const row = storedFrom([stepless(cc), stepless(codex)]);
    const done = (agentModelId: string, day: number) =>
      clean({ agentModelId, stepsReached: [], endedAt: at(day) });
    const later = [
      done(cc, 10),
      done(codex, 10),
      done(cc, 11),
      done(codex, 11),
    ];
    expect(pass(later, [row]).statusChanges).toEqual([]);
    const requested = new Map(
      later.map(
        (r) => [r.runId, new Set(['GET api.mailer.test/domains'])] as const,
      ),
    );
    expect(
      pass(later, [row], snapshot(), requested).statusChanges,
    ).toMatchObject([{ change: { to: 'fixed' } }]);
  });
});

const pickedPostmark = (agentModelId: string) =>
  run({
    agentModelId,
    outcome: null,
    workflowVersionId: null,
    stepsReached: [],
    namedProduct: false,
    finalChoice: {
      kind: 'competitor',
      key: 'postmarkapp.test',
      unlistedName: null,
      seq: 20,
    },
  });

describe('find and choose', () => {
  // Fails if someone decides couldn't find it from a run whose record was
  // not read: it is not proof the agent never fetched Mailer's pages.
  it('decides couldnt find it only from read records', () => {
    const runs = [pickedPostmark(cc), pickedPostmark(codex)];
    const vault = snapshot();
    const hits = observeRuns(runs, vault, workflows);
    const ask = (fetches: Map<string, boolean>) =>
      decideCause({
        hits,
        findOrChoose: true,
        fetches,
        snapshot: vault,
        facts: factIndex(vault),
      });
    expect(ask(new Map())).toBeNull();
    // Mentions judging could not answer are no proof the product was never named.
    const unjudged = runs.map((r) => ({ ...r, namedJudged: false }));
    expect(
      decideCause({
        hits: observeRuns(unjudged, vault, workflows),
        findOrChoose: true,
        fetches: new Map(unjudged.map((r) => [r.runId, false] as const)),
        snapshot: vault,
        facts: factIndex(vault),
      }),
    ).toBeNull();
    expect(ask(new Map(runs.map((r) => [r.runId, false] as const)))).toBe(
      'couldnt_find_it',
    );
  });

  // Fails if someone reads a missing or cut-off network log as proof the run
  // never requested a company host: couldn't find it would be set untruly.
  it('decides a company fetch only from a readable, complete network log', () => {
    const vault = snapshot();
    const request = {
      kind: 'request' as const,
      seq: 4,
      method: 'GET',
      host: 'api.mailer.test',
      path: '/emails',
      status: 200,
      output: null,
      url: 'https://api.mailer.test/emails',
      receivedBytes: 1_000,
      browser: null,
    };
    const none = { steps: [], networkRead: true, networkComplete: true };
    expect(fetchedCompanyHost(none, null, vault)).toBe(false);
    expect(
      fetchedCompanyHost({ ...none, networkRead: false }, null, vault),
    ).toBeUndefined();
    expect(
      fetchedCompanyHost({ ...none, networkComplete: false }, null, vault),
    ).toBeUndefined();
    expect(
      fetchedCompanyHost(
        { ...none, networkComplete: false, steps: [request] },
        null,
        vault,
      ),
    ).toBe(true);
    // A request after the final choice is not "before the answer".
    expect(fetchedCompanyHost({ ...none, steps: [request] }, 3, vault)).toBe(
      false,
    );
  });

  // Fails if someone accepts a third-party source or looks up a model abstention as a real key.
  it.each([
    { key: 'send-email', host: 'api.postmarkapp.test', verdict: 'not_proven' },
    { key: 'send-email', host: 'api.mailer.test', verdict: 'proven' },
    { key: 'none', host: 'api.mailer.test', verdict: 'not_proven' },
    { key: '', host: 'api.mailer.test', verdict: 'not_proven' },
  ])(
    'stores $verdict for model key "$key" sourced at $host',
    ({ key, host, verdict }) => {
      const vault = snapshot();
      const withCapabilityKey = {
        ...vault,
        products: vault.products.map((product) => ({
          ...product,
          capabilities: product.capabilities.map((capability) =>
            capability.key === 'send-email'
              ? { ...capability, key }
              : capability,
          ),
        })),
      };
      expect(
        decideCapabilityTruth({
          snapshot: withCapabilityKey,
          scenarioVersionId: scenarioVersion,
          productKey: 'mailer',
          capabilityKey: matchedCapabilityKey(key),
          sourceUrls: new Map([
            [MAILER_FACT.sendJob, [`https://${host}/emails`]],
          ]),
        }),
      ).toMatchObject({ verdict, capabilityKey: key === '' ? 'none' : key });
    },
  );

  // Fails if someone counts a run whose final choice judging did not answer
  // as having run the ask cleanly: an unknown choice is no proof it is gone.
  it('leaves runs with an unjudged choice out of the runs of the ask', () => {
    const [upsert] = pass([
      pickedPostmark(cc),
      pickedPostmark(codex),
      run({ agentModelId: codex, choiceJudged: false }),
      run({ agentModelId: codex }),
    ]).upserts;
    expect(upsert?.lastPass.pairs).toEqual(
      expect.arrayContaining([{ agentModelId: codex, reached: 2, hit: 1 }]),
    );
  });
});

describe('wording', () => {
  // Fails if someone puts an address in the headline or a cause or
  // a fix into the evidence-only prompt.
  it('keeps addresses out of the headline and causes out of the prompt', () => {
    const [upsert] = pass([
      blocked(),
      blocked({ agentModelId: codex }),
    ]).upserts;
    if (upsert === undefined) throw new Error('nothing raised');
    const input = {
      whatHappened: upsert.key.whatHappened,
      switched: false,
      stage: 'use' as RecommendationStage,
      status: 'open' as RecommendationStatus,
      lastPass: upsert.lastPass,
      names: new Map([
        [cc, 'Claude Code · Opus 5.5'],
        [codex, 'Codex · gpt-6.1-sol'],
      ]),
    };
    expect(headline(input)).toBe("Agents can't send an email with Mailer");
    // A Fixed card is in the past: runs show agents no longer stop.
    expect(line({ ...input, status: 'fixed' })).toMatch(/and they stopped\.$/);
    // A choose problem's runs reached the product: never "never reach".
    expect(
      line({ ...input, whatHappened: 'picked_a_competitor', stage: 'choose' }),
    ).not.toMatch(/never reach/);
    const prompt = evidencePrompt(input);
    expect(prompt).toContain('POST api.mailer.test/emails');
    expect(prompt).not.toMatch(/cause|unhelpful|we're preparing|fix coming/i);
    // Fails if the per-agent heading is written with no agent under it, as
    // it was for a problem no run reached in the last 7 days.
    expect(prompt).toContain('Per agent, runs that reached this point');
    expect(
      evidencePrompt({ ...input, lastPass: { ...input.lastPass, pairs: [] } }),
    ).not.toContain('Per agent');
  });

  // Fails if someone ignores lastPass.summary, dumps raw HTML into line(), or
  // omits the failing request when step is null.
  it('renders model summary when present, drops HTML replies, and names the request when step is null', () => {
    const baseInput = {
      whatHappened: 'blocked' as const,
      switched: false,
      stage: 'use' as RecommendationStage,
      status: 'open' as RecommendationStatus,
      names: new Map([[cc, 'Claude Code · Opus 5.5']]),
    };
    const baseLastPass = {
      pairs: [{ agentModelId: cc, reached: 2, hit: 2 }],
      daysSeen: 1,
      choices: [],
      choseProduct: [],
      step: null,
      reachedBy: [],
      productName: 'Antifailure',
      topic: null,
      request: 'GET antifailure.dev/docs/quickstart',
      quote: null,
    };

    const htmlLine = line({
      ...baseInput,
      lastPass: {
        ...baseLastPass,
        reply: {
          status: 404,
          text: '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"></head><body>Not found</body></html>',
        },
      },
    });
    expect(htmlLine).toBe(
      'They call GET antifailure.dev/docs/quickstart, Antifailure replies 404, and they stop.',
    );

    const summarizedLine = line({
      ...baseInput,
      lastPass: {
        ...baseLastPass,
        productName: 'Latchkey',
        request: 'POST api.latchkey.test/jobs',
        reply: {
          status: 403,
          text: '{"error":"This API key cannot run jobs: it lacks the jobs:run scope."}',
        },
        summary:
          'POST api.latchkey.test/jobs returned 403 because the API key lacks the jobs:run scope.',
      },
    });
    expect(summarizedLine).toBe(
      'POST api.latchkey.test/jobs returned 403 because the API key lacks the jobs:run scope.',
    );
  });
});

describe('recommendation evidence integrity', () => {
  it('skips invented addresses and missing credentials before selecting the product failure', () => {
    const failure = blocked().failures[0]!;
    const runs = [cc, codex].map((agentModelId) =>
      run({
        agentModelId,
        failures: [
          {
            ...failure,
            seq: 1,
            failureKind: 'not_a_problem',
            subjectPlace: 'GET api.example.com/imaginary',
          },
          {
            ...failure,
            seq: 2,
            failureKind: 'missing_credentials',
            responseStatus: 401,
          },
          { ...failure, seq: 3, subjectPlace: 'POST api.example.com/emails' },
        ],
      }),
    );
    expect(pass(runs).upserts.map((row) => row.key.place)).toEqual([
      'POST api.example.com/emails',
    ]);
    expect(
      pass(runs.map((one) => ({ ...one, failures: one.failures.slice(0, 2) })))
        .upserts,
    ).toEqual([]);
  });

  it.each([
    {
      place: 'POST api.example.com/auth/device/poll',
      surface: 'api',
      status: 403,
      expected: [],
    },
    // Fails if the product signup exception includes OAuth client registration.
    {
      place: 'POST mcp.test/oauth/register',
      surface: 'mcp_server',
      status: 422,
      expected: [],
    },
    {
      place: 'POST api.example.com/signup',
      surface: 'sign_up',
      status: 422,
      expected: ['sign_up'],
    },
    // Fails if someone rejects auth paths before recognizing signup requests.
    {
      place: 'POST api.example.com/auth/v1/signup',
      surface: 'sign_up',
      status: 422,
      expected: ['sign_up'],
    },
    {
      place: 'docs.example.com/guides/sign-up',
      surface: 'docs',
      status: 404,
      expected: ['use'],
    },
    {
      place: 'docs.example.com/guides/sign-in',
      surface: 'docs',
      status: 404,
      expected: ['use'],
    },
  ] as const)(
    'uses the correct failure rules for $place',
    ({ place, surface, status, expected }) => {
      const failure = blocked().failures[0]!;
      const runs = [cc, codex].map((agentModelId) =>
        run({
          agentModelId,
          failures: [
            {
              ...failure,
              subjectPlace: place,
              surface,
              failureKind:
                surface === 'docs'
                  ? 'product_docs_problem'
                  : 'product_api_error',
              responseStatus: status,
            },
          ],
        }),
      );
      expect(pass(runs).upserts.map((row) => row.stage)).toEqual(expected);
    },
  );

  it('waits for two clean reaches from one active pair when all hitting pairs retire', () => {
    const row = storedFrom([
      blocked({ agentModelId: codex }),
      blocked({ agentModelId: codex }),
    ]);
    const runs = [clean({ endedAt: at(11) }), clean({ endedAt: at(12) })];
    const vault = snapshot();
    const input = {
      runs,
      workflows,
      observations: [],
      stored: [row],
      fetches: new Map<string, boolean>(),
      touched: new Map<string, Set<string>>(),
      truths: new Map(),
      snapshot: vault,
      facts: factIndex(vault),
      activePairIds: new Set([cc, 'another-active-pair']),
      activeEvidenceRunIds: new Set([
        ...row.observations.map((one) => one.runId),
        ...runs.map((one) => one.runId),
      ]),
    };
    expect(
      computePass({
        ...input,
        runs: [runs[0]!, { ...runs[1]!, agentModelId: 'another-active-pair' }],
      }).statusChanges,
    ).toEqual([]);
    expect(computePass(input).statusChanges).toEqual([
      {
        id: row.id,
        change: { to: 'fixed', runIds: runs.map((one) => one.runId) },
      },
    ]);
  });

  it('counts a later hit at an existing endpoint even when another failure comes first', () => {
    const failure = blocked().failures[0]!;
    const target = { ...failure, subjectPlace: 'POST api.example.com/emails' };
    const row = storedFrom([
      run({ failures: [target] }),
      run({ failures: [target] }),
    ]);
    const runs = [10, 11].map((d) =>
      run({
        endedAt: at(d, 11),
        failures: [
          { ...failure, seq: 1, subjectPlace: 'POST app.example.com/emails' },
          target,
        ],
      }),
    );
    const plan = pass(runs, [row]);
    expect(
      plan.upserts.find((one) => one.key.place === target.subjectPlace)
        ?.lastPass.pairs,
    ).toEqual([{ agentModelId: cc, reached: 2, hit: 2 }]);
    expect(plan.statusChanges).toEqual([]);
  });

  // A matching step key alone cannot show a request reached the host.
  it('does not count another host on the same workflow step as clean evidence', () => {
    const row = storedFrom([blocked(), blocked()]);
    const runs = [10, 11].map((d) =>
      clean({
        endedAt: at(d, 11),
        stepsReached: [
          { stepKey: 'send', alternativeKey: 'send-from-dashboard' },
        ],
      }),
    );
    const touched = new Map(
      runs.map((one) => [one.runId, new Set(['POST app.example.com/emails'])]),
    );
    expect(pass(runs, [row], snapshot(), touched).statusChanges).toEqual([]);
  });

  it('never uses a hostless historical request as evidence that a host-specific issue cleared', () => {
    const failure = blocked().failures[0]!;
    const hit = { ...failure, subjectPlace: 'POST api.mailer.test/emails' };
    const row = storedFrom([
      run({ failures: [hit] }),
      run({ failures: [hit] }),
    ]);
    const ambiguous = [10, 11].map((d) =>
      run({
        endedAt: at(d, 11),
        failures: [{ ...failure, subjectPlace: 'POST /emails' }],
      }),
    );
    expect(pass(ambiguous, [row]).statusChanges).toEqual([]);
  });

  it('leaves a legacy request alone when failures name two hosts for its path', () => {
    const row = storedFrom([blocked(), blocked()]);
    const legacy = { ...row, key: { ...row.key, place: 'POST /emails' } };
    const failure = blocked().failures[0]!;
    const runs = ['api.example.com', 'preview.example.com'].map((host) =>
      blocked({
        failures: [{ ...failure, subjectPlace: `POST ${host}/emails` }],
      }),
    );
    expect(matchLegacyRequests([legacy], runs)).toEqual([legacy]);
  });

  // Fails if quiet matching accepts the first host instead of requiring one.
  it('leaves a quiet legacy request hostless when records name two hosts', () => {
    const row = storedFrom([blocked(), blocked()]);
    const legacy = { ...row, key: { ...row.key, place: 'POST /emails' } };
    const touched = new Map(
      legacy.observations.map(({ runId }, index) => [
        runId,
        new Set([
          index === 0
            ? 'POST api.example.com/emails'
            : 'POST preview.example.com/emails',
        ]),
      ]),
    );
    expect(matchLegacyRequests([legacy], [], { workflows, touched })).toEqual([
      legacy,
    ]);
  });

  it('raises no Find or Choose issue when the vault has no company surface', () => {
    const vault = snapshot();
    expect(
      pass([pickedPostmark(cc), pickedPostmark(codex)], [], {
        ...vault,
        company: { ...vault.company, surfaces: [] },
        products: vault.products.map((product) => ({
          ...product,
          surfaces: [],
        })),
      }).upserts,
    ).toEqual([]);
  });

  // Fails if someone drops the legacy surface when the vault has no address.
  it('keeps the legacy display place when the vault cannot suggest one', () => {
    const vault = snapshot();
    const runs = [pickedPostmark(cc), pickedPostmark(codex)];
    const row = storedFrom(runs);
    const legacyPlace = 'old.example.com/docs';
    const lastPass = { ...row.lastPass, displayPlace: undefined };
    const withoutSurfaces = {
      ...vault,
      company: { ...vault.company, surfaces: [] },
      products: vault.products.map((product) => ({ ...product, surfaces: [] })),
    };
    expect(
      pass([], [{ ...row, legacyPlace, lastPass }], withoutSurfaces).upserts[0]
        ?.lastPass.displayPlace,
    ).toBe(legacyPlace);
  });

  it('uses a stable product identity when the suggested vault host changes', () => {
    const vault = snapshot();
    const changeHost = <
      T extends typeof vault.company | (typeof vault.products)[number],
    >(
      owner: T,
    ) => ({
      ...owner,
      surfaces: owner.surfaces.map((surface) => ({
        ...surface,
        facts: {
          ...surface.facts,
          host: surface.facts.host?.map((fact) => ({
            ...fact,
            value: { ...fact.value, host: 'new.example.com' },
          })),
        },
      })),
    });
    const republished = {
      ...vault,
      company: changeHost(vault.company),
      products: vault.products.map(changeHost),
    };
    const runs = [pickedPostmark(cc), pickedPostmark(codex)];
    const before = pass(runs, [], vault).upserts;
    const after = pass(runs, [], republished).upserts;
    expect(after[0]?.key).toEqual(before[0]?.key);
    expect(after[0]?.surface).toBe(before[0]?.surface);
  });

  it('fixes from clean runs of the active hitting pair after the other pair retires', () => {
    const row = storedFrom([blocked(), blocked({ agentModelId: codex })]);
    const runs = [10, 11].map((d) => clean({ endedAt: at(d, 11) }));
    const vault = snapshot();
    const input = {
      runs,
      workflows,
      observations: [],
      stored: [row],
      fetches: new Map<string, boolean>(),
      touched: new Map<string, Set<string>>(),
      truths: new Map(),
      snapshot: vault,
      facts: factIndex(vault),
      activePairIds: new Set([cc]),
      activeEvidenceRunIds: new Set(row.observations.map((one) => one.runId)),
    };
    expect(computePass(input).statusChanges).toMatchObject([
      { id: row.id, change: { to: 'fixed' } },
    ]);
  });
});

// Fails if a completed judgment with an unobservable or undetermined outcome
// is accepted as clean evidence that the product failure went away.
it.each(['unobservable', 'undetermined'] as const)(
  'keeps a recommendation open when later runs are %s',
  (outcome) => {
    const issue = storedFrom([blocked(), blocked()]);
    const later = [
      clean({ endedAt: at(11), outcome }),
      clean({ endedAt: at(12), outcome }),
    ];
    expect(pass(later, [issue]).statusChanges).toEqual([]);
  },
);

describe('find/choose data quality guards', () => {
  // Fails if an unlisted final_choice naming the workspace's own brand or host
  // raises a fake competitor recommendation or misses contrast counts.
  it('ignores unlisted choices naming the workspace brand or host and counts them as own picks', () => {
    const ownName = run({
      agentModelId: cc,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'Mailer',
        seq: 12,
      },
    });
    const ownHost = run({
      agentModelId: codex,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'https://mailer.test/',
        seq: 14,
      },
    });
    expect(pass([ownName, ownHost]).upserts).toEqual([]);

    const compA = run({
      agentModelId: cc,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'mailer-xyz.test',
        seq: 15,
      },
    });
    const compB = run({
      agentModelId: cc,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'mailer-xyz.test',
        seq: 16,
      },
    });
    const result = pass([compA, compB, ownHost]);
    expect(result.upserts).toHaveLength(1);
    expect(result.upserts[0]?.lastPass.choices).toEqual([
      { product: 'mailer-xyz.test', runs: 2 },
    ]);
    expect(result.upserts[0]?.lastPass.choseProduct).toEqual(
      expect.arrayContaining([{ agentModelId: codex, runs: 1, chose: 1 }]),
    );
  });

  // Fails if final_choice.quote or askText is dropped on find/choose rows,
  // or if case-only choice duplicates split counts.
  it('propagates askText, falls back to finalChoice quote, and dedupes choice casing', () => {
    const askText = 'Send transactional emails with minimal setup';
    const first = run({
      agentModelId: cc,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      namedProduct: false,
      askText,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'postmark',
        seq: 10,
        quote: 'Selected Postmark for fast transactional delivery.',
      },
    });
    const second = run({
      agentModelId: codex,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      namedProduct: false,
      askText,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'Postmark',
        seq: 11,
        quote: 'Chose Postmark after reviewing API docs.',
      },
    });
    const [upserted] = pass([first, second]).upserts;
    // Stored lastPass omits askText in PR #1006 for API rollback safety; reads resolve it from evidence runs.
    expect(upserted?.lastPass.askText).toBeUndefined();
    expect(upserted?.lastPass.quote).toBe(
      'Chose Postmark after reviewing API docs.',
    );
    expect(upserted?.lastPass.choices).toEqual([
      { product: 'Postmark', runs: 2 },
    ]);
    const wordingInput = {
      whatHappened: 'picked_a_competitor' as const,
      switched: false,
      stage: 'find' as RecommendationStage,
      status: 'open' as RecommendationStatus,
      askText,
      lastPass: upserted!.lastPass,
      names: new Map([
        [cc, 'Claude Code'],
        [codex, 'Codex'],
      ]),
    };
    expect(line(wordingInput)).toContain(
      'Chose Postmark after reviewing API docs.',
    );
    expect(evidencePrompt(wordingInput)).toContain(`User ask: "${askText}"`);

    // A whitespace-only reason_against quote must not mask finalChoice.quote.
    const blankReason = run({
      agentModelId: cc,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      reasonAgainst: { seq: 9, quote: '   \n  ' },
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'Postmark',
        seq: 10,
        quote: 'Chose Postmark for webhooks.',
      },
    });
    const blankReason2 = run({
      agentModelId: codex,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      reasonAgainst: { seq: 9, quote: '   ' },
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'Postmark',
        seq: 11,
        quote: 'Chose Postmark for webhooks.',
      },
    });
    expect(pass([blankReason, blankReason2]).upserts[0]?.lastPass.quote).toBe(
      'Chose Postmark for webhooks.',
    );
  });

  // Fails if a path-scoped surface claims the whole host, rejects default ports,
  // folds dots on foreign hostnames, or credits a sibling product as a win.
  it('enforces path-scoped host ownership and target-product contrast attribution', () => {
    const baseSnapshot = snapshot();
    const baseProduct = baseSnapshot.products[0]!;
    const acmeFact = <T>(n: number, value: T) => ({
      id: vaultFactId(n),
      status: 'accepted' as const,
      value,
    });
    const acmeSnapshot: BrandVaultSnapshot = {
      ...baseSnapshot,
      company: {
        ...baseSnapshot.company,
        key: 'acme',
        facts: { name: [acmeFact(0x901, { text: 'Acme' })] },
        surfaces: [],
      },
      products: [
        {
          ...baseProduct,
          key: 'acme-api',
          facts: { name: [acmeFact(0x902, { text: 'Acme API' })] },
          surfaces: [
            {
              key: 'repo',
              kind: 'docs',
              facts: {
                host: [
                  acmeFact(0x903, { host: 'github.com', path: '/acme/api' }),
                ],
              },
            },
          ],
        },
        {
          ...baseProduct,
          key: 'acme-cli',
          facts: { name: [acmeFact(0x904, { text: 'Acme CLI' })] },
          surfaces: [
            {
              key: 'cli-site',
              kind: 'website',
              facts: { host: [acmeFact(0x905, { host: 'cli.acme.test' })] },
            },
          ],
        },
      ],
    };

    const ownPortUrl = run({
      productKey: 'acme-api',
      agentModelId: cc,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'https://github.com:443/acme/api',
        seq: 10,
      },
    });
    const siblingPick = run({
      productKey: 'acme-api',
      agentModelId: codex,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'Acme CLI',
        seq: 11,
      },
    });
    const foreignRepo1 = run({
      productKey: 'acme-api',
      agentModelId: cc,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'github.com/other/tool',
        seq: 12,
      },
    });
    const foreignRepo2 = run({
      productKey: 'acme-api',
      agentModelId: cc,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'github.com/other/tool',
        seq: 13,
      },
    });
    const foreignDotHost1 = run({
      productKey: 'acme-api',
      agentModelId: codex,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'acme.api',
        seq: 14,
      },
    });
    const foreignDotHost2 = run({
      productKey: 'acme-api',
      agentModelId: codex,
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'acme.api',
        seq: 15,
      },
    });

    const runs = [
      ownPortUrl,
      siblingPick,
      foreignRepo1,
      foreignRepo2,
      foreignDotHost1,
      foreignDotHost2,
    ];
    const result = computePass({
      runs,
      observations: observeRuns(runs, acmeSnapshot, workflows),
      stored: [],
      workflows,
      activePairIds: new Set([cc, codex]),
      activeEvidenceRunIds: new Set(runs.map((r) => r.runId)),
      fetches: new Map(),
      touched: new Map(),
      truths: new Map(),
      snapshot: acmeSnapshot,
      facts: factIndex(acmeSnapshot),
    });

    expect(result.upserts).toHaveLength(1);
    expect(result.upserts[0]?.lastPass.choices).toEqual([
      { product: 'acme.api', runs: 2 },
      { product: 'github.com/other/tool', runs: 2 },
    ]);
    // Own port URL credits acme-api (cc: 1/3); sibling Acme CLI does NOT (codex: 0/3).
    expect(result.upserts[0]?.lastPass.choseProduct).toEqual(
      expect.arrayContaining([
        { agentModelId: cc, runs: 3, chose: 1 },
        { agentModelId: codex, runs: 3, chose: 0 },
      ]),
    );
  });

  // Fails if quiet legacy rows keep case-only duplicate choices instead of merging them.
  it('merges case-duplicate choices on quiet stored rows', () => {
    const legacyRow: StoredRecommendation = {
      id: vaultFactId(0x950),
      key: {
        whatHappened: 'picked_a_competitor',
        place: 'product:mailer',
        scenarioId: scenario,
      },
      stage: 'find',
      surface: 'website',
      status: 'open',
      statusChangedAt: at(1),
      cause: null,
      truth: null,
      firstSeenAt: at(1),
      lastSeenAt: at(2),
      observations: [{ runId: vaultFactId(0x951), seq: 10, agentModelId: cc }],
      lastPass: {
        pairs: [{ agentModelId: cc, reached: 3, hit: 3 }],
        daysSeen: 2,
        choices: [
          { product: 'postmark', runs: 1 },
          { product: 'Postmark', runs: 2 },
        ],
        choseProduct: [],
        step: null,
        reachedBy: [],
        productName: 'Mailer',
        topic: 'email',
        request: null,
        reply: null,
        quote: null,
      },
    };
    const [upserted] = pass([], [legacyRow]).upserts;
    expect(upserted?.lastPass.choices).toEqual([
      { product: 'Postmark', runs: 3 },
    ]);
  });

  // Fails if the summary contract stops accepting mixed-version API payloads.
  it('accepts recommendation summaries both with and without askText', () => {
    const base = {
      id: vaultFactId(0x960),
      status: 'open',
      cameBack: false,
      whatHappened: 'blocked',
      failedAs: null,
      switched: false,
      cause: null,
      stage: 'use',
      surface: 'docs',
      headline: 'Headline',
      line: 'Line',
      affects: 'Affects Claude Code',
      mutedReason: null,
      lastSeenAt: '2026-11-14T00:00:00.000Z',
      test: null,
    };
    expect(recommendationSummarySchema.safeParse(base).success).toBe(true);
    expect(
      recommendationSummarySchema.safeParse({ ...base, askText: null }).success,
    ).toBe(true);
    expect(
      recommendationSummarySchema.safeParse({
        ...base,
        askText: 'Send transactional email',
      }).success,
    ).toBe(true);
  });

  // Fails if one hit on an older ask version can combine with one hit on a
  // newer ask version to raise a find/choose recommendation.
  it('requires hits on the same scenario version to raise a find/choose row', () => {
    const v1Hit = run({
      agentModelId: cc,
      scenarioVersionId: vaultFactId(0x971),
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      endedAt: at(1),
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'Postmark',
        seq: 10,
      },
    });
    const v2Hit = run({
      agentModelId: codex,
      scenarioVersionId: vaultFactId(0x972),
      workflowId: null,
      workflowVersionId: null,
      outcome: null,
      endedAt: at(2),
      finalChoice: {
        kind: 'unlisted',
        key: null,
        unlistedName: 'Postmark',
        seq: 11,
      },
    });
    expect(pass([v1Hit, v2Hit]).upserts).toEqual([]);
  });

  // Fails if blank evidence spends a cause call, or if model causes override
  // deterministic causes, unproven rows, or an already-set cause.
  it('gates model cause questions on concrete evidence and precedence', () => {
    const base = {
      productName: 'Mailer',
      stage: 'choose',
      surface: 'website',
      whatHappened: 'picked_a_competitor',
      place: 'mailer.test',
      askText: 'Send email',
      choices: [{ product: 'Postmark', runs: 2 }],
      request: null,
      reply: null,
      quote: null,
    };
    expect(causeQuestion(base)).toBeUndefined();
    expect(
      causeQuestion({ ...base, quote: 'Could not verify current features.' }),
    ).toBeDefined();
    expect(
      causeQuestion({
        ...base,
        reply: { status: 422, text: 'Invalid payload' },
      }),
    ).toBeDefined();

    const hits = [pickedPostmark(cc), pickedPostmark(codex)];
    const key = `picked_a_competitor\nproduct:mailer\n${scenario}`;
    const baseSnap = snapshot();
    const runPassWithCause = (opts: {
      proven: boolean;
      stored?: StoredRecommendation[];
      evidenceRunId?: string | null;
      fetches?: Map<string, boolean>;
    }) =>
      computePass({
        runs: hits,
        observations: observeRuns(hits, baseSnap, workflows),
        stored: opts.stored ?? [],
        workflows,
        activePairIds: new Set([cc, codex]),
        activeEvidenceRunIds: new Set(hits.map((r) => r.runId)),
        fetches: opts.fetches ?? new Map(),
        touched: new Map(),
        truths: new Map([
          [
            key,
            {
              route: 'capability',
              verdict: opts.proven ? 'proven' : 'not_proven',
              capabilityKey: 'send-email',
              factIds: opts.proven ? [MAILER_FACT.sendJob] : [],
              vaultVersionId: baseSnap.versionId,
              scenarioVersionId: scenarioVersion,
            },
          ],
        ]),
        causes: new Map([
          [
            key,
            {
              cause: 'wrong_or_stale_content' as const,
              evidenceRunId:
                opts.evidenceRunId === undefined
                  ? hits[1]!.runId
                  : opts.evidenceRunId,
            },
          ],
        ]),
        snapshot: baseSnap,
        facts: factIndex(baseSnap),
      });

    // Unproven row never receives a model cause.
    expect(runPassWithCause({ proven: false }).upserts[0]?.cause).toBeNull();
    // Proven row with surviving evidence run receives the model cause.
    expect(runPassWithCause({ proven: true }).upserts[0]?.cause).toBe(
      'wrong_or_stale_content',
    );
    // Deleted evidence run (absent from activeEvidenceRunIds) is rejected.
    expect(
      runPassWithCause({
        proven: true,
        evidenceRunId: vaultFactId(0x999),
      }).upserts[0]?.cause,
    ).toBeNull();
    // Deterministic cause (couldnt_find_it) wins over model cause.
    expect(
      runPassWithCause({
        proven: true,
        fetches: new Map(hits.map((h) => [h.runId, false])),
      }).upserts[0]?.cause,
    ).toBe('couldnt_find_it');
    // An already-set stored cause is never overwritten.
    const existingRow: StoredRecommendation = {
      id: vaultFactId(0x988),
      key: {
        whatHappened: 'picked_a_competitor',
        place: 'product:mailer',
        scenarioId: scenario,
      },
      stage: 'choose',
      surface: 'website',
      status: 'open',
      statusChangedAt: at(1),
      cause: 'unexpected_naming',
      truth: null,
      firstSeenAt: at(1),
      lastSeenAt: at(2),
      observations: [{ runId: hits[0]!.runId, seq: 10, agentModelId: cc }],
      lastPass: {
        pairs: [{ agentModelId: cc, reached: 1, hit: 1 }],
        daysSeen: 1,
        choices: [{ product: 'Postmark', runs: 1 }],
        choseProduct: [],
        step: null,
        reachedBy: [],
        productName: 'Mailer',
        topic: 'email',
        request: null,
        reply: null,
        quote: null,
      },
    };
    expect(
      runPassWithCause({ proven: true, stored: [existingRow] }).upserts[0]
        ?.cause,
    ).toBe('unexpected_naming');
  });
});
