import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';

import {
  blobIntegrity,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import {
  simulationPersonaConsentButtonAnswerSchema,
  simulationPersonaLoginFieldsAnswerSchema,
  simulationPersonaSignedInAnswerSchema,
  type SimulationPagePurpose,
  type SimulationPersonaAction,
  type SimulationPersonaPage,
  type SimulationPersonaPageAnswer,
  type SimulationPersonaQuestion,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import {
  markSecrets,
  mintSimulationRunToken,
  SIMULATION_RUN_TOKEN_MARGIN_SECONDS,
  simulationRunTokenBaseUrl,
} from '@agentrail/simulation-tokens';
import { z } from 'zod';

import { ModelProviderError } from '../../ports/model-client.js';
import {
  PersonaProviderError,
  type PersonaCallBounds,
  type PersonaChat,
  type PersonaChooser,
} from '../../ports/simulation-persona.js';
import {
  choiceSchema,
  choiceSystem,
  choiceUser,
  PERSONA_CHOICE_MODEL,
  type PersonaChoice,
} from '../../prompts/simulation-persona/choice.js';
import {
  DEFAULT_PERSONA_BRIEF,
  personaSystem,
  personaUser,
} from '../../prompts/simulation-persona/default-persona.js';
import {
  PAGE_SYSTEM,
  pageSchema,
  pageUser,
} from '../../prompts/simulation-persona/page.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import {
  AssignmentBuildError,
  buildAssignments,
} from '../simulations/assignment-building.js';
import {
  deleteSimulatedUserArtifact,
  findPersonaRun,
  findSimulatedUserKeys,
  insertSimulatedUserArtifact,
  lockAttempt,
  recordPersonaFailure,
} from './repository.js';
import {
  nextFileNumber,
  simulatedUserKey,
  type SimulatedUserFile,
} from './simulated-user-record.js';

/**
 * A run's default persona, answering as the developer who gave the agent its
 * task. Claude Haiku picks what kind of answer the agent
 * needs; Gemma writes the words; an action the simulated user takes is
 * recorded in the attempt's `simulated-user/<n>.json` before it is answered.
 * Gemma's and Claude's rate limits are waited out until the route's
 * deadline (their adapters); any other failure is the answer, and the image
 * decides what the agent is told. What the calls spent is not added to the
 * run's usage: that is the agent's own spend.
 */

/**
 * The simulated user's record of an action could not be written. Nothing is
 * acted on: the answer is that the persona couldn't help.
 */
export class SimulatedUserRecordError extends Error {
  override readonly name = 'SimulatedUserRecordError';
}

export type PersonaValidationIssueKind =
  'invalid_json' | 'invalid_shape' | 'absent_node';

/**
 * The persona chooser answered with text that could not be parsed as JSON,
 * did not match the expected answer schema, or named a node absent from the
 * page. Carries only safe structural diagnostics — never page text, field
 * values, raw model text, or rejected node values.
 */
export class PersonaAnswerValidationError extends Error {
  override readonly name = 'PersonaAnswerValidationError';
  readonly provider = 'anthropic';
  readonly reason: string;
  readonly question: string;
  readonly issueKind: PersonaValidationIssueKind;
  readonly providerRequestId: string | null;
  readonly nodeCount?: number;

  constructor(
    message: string,
    diagnostics: {
      readonly question: string;
      readonly issueKind: PersonaValidationIssueKind;
      readonly providerRequestId: string | null;
      readonly nodeCount?: number;
    },
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.question = diagnostics.question;
    this.issueKind = diagnostics.issueKind;
    this.reason = `${diagnostics.question}:${diagnostics.issueKind}`;
    this.providerRequestId = diagnostics.providerRequestId;
    if (diagnostics.nodeCount !== undefined) {
      this.nodeCount = diagnostics.nodeCount;
    }
  }
}

/** What one call to the words model took, for its log line. */
export interface PersonaCall {
  readonly model: string;
  readonly durationMs: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

/** A failure the route reports, under its own name. */
export type PersonaFailure =
  | PersonaProviderError
  | ModelProviderError
  | PersonaAnswerValidationError
  | SimulatedUserRecordError
  | AssignmentBuildError;

export type PersonaOutcome =
  | { readonly kind: 'unknown_execution' }
  /** `reply` is null when the agent is not waiting on the persona. */
  | {
      readonly kind: 'answered';
      readonly reply: string | null;
      readonly action?: SimulationPersonaAction;
      readonly call?: PersonaCall;
    }
  | { readonly kind: 'page'; readonly answer: SimulationPersonaPageAnswer }
  /** A model's keys are not set here: ours to fix, not the provider's. */
  | { readonly kind: 'unavailable'; readonly reason: string }
  /** `reason` is the sentence the image records as why there was no reply. */
  | {
      readonly kind: 'failed';
      readonly reason: string;
      readonly error?: PersonaFailure;
      readonly call?: PersonaCall;
    };

export interface SimulationPersonaService {
  /**
   * `bounds` say when the request that asked must have its answer, and hear
   * of each rate limit waited out on the way.
   */
  answer(
    executionId: string,
    request: SimulationPersonaQuestion | SimulationPersonaPage,
    signal: AbortSignal | undefined,
    bounds: PersonaCallBounds,
  ): Promise<PersonaOutcome>;
  /**
   * A page with no run behind it: a connector inspection's sign-in, whose
   * caller has already checked the inspection is running. A page reads no
   * run's prompt, so nothing here is a tenant's.
   */
  answerPage(
    page: SimulationPersonaPage,
    signal: AbortSignal | undefined,
    bounds: PersonaCallBounds,
  ): Promise<PersonaOutcome>;
  /**
   * The attempt's driver read a failure where the persona's answer to a
   * question should be. The driver ends the agent on it, so the attempt is
   * stopping for a reason of ours: kept on the attempt, while it is open,
   * for its report (`persona-failure.ts`). An attempt that does not exist,
   * or has ended, is left as it is.
   */
  recordUnanswered(executionId: string): Promise<void>;
}

export interface SimulationPersonaDependencies {
  readonly database: DatabaseRuntime['db'];
  /** The Workers AI model path the words are written with. */
  readonly model: string;
  /**
   * Kept before the route's deadline for each model's last try: no rate
   * limit is waited out into it.
   */
  readonly lastTryMs: { readonly words: number; readonly choice: number };
  /** Absent when Workers AI's keys are not set. */
  readonly chat: PersonaChat | undefined;
  /** Claude, for the choice, a link and a page; absent without its key. */
  readonly chooser: PersonaChooser | undefined;
  /** The record store the simulated-user files go to. */
  readonly records: BlobStore | undefined;
  /** What the claim built the attempt's secrets from, to mark them again. */
  readonly secrets: {
    readonly snapshots: SnapshotReader | undefined;
    readonly testCredentialKey: Buffer;
    readonly runTokenSecret: string;
    readonly gatewayBaseUrl: string;
  };
  /**
   * Whether an id a run token names that is no run's attempt is an SDK
   * setup attempt's, whose agent has no developer to ask. Absent, none is.
   */
  readonly isSetupAttempt?: (executionId: string) => Promise<boolean>;
  readonly now?: () => Date;
}

/**
 * What an SDK setup attempt's agent is told when it asks with its ask tool:
 * nobody is there, as #514 answered (`d67be476d`). Its instructions say so
 * too, and an agent that asks anyway keeps working.
 */
export const NO_ONE_TO_ASK =
  'Nobody is available to answer. Make the safest choice, and say what you chose in followUps.';

const MISSING_WORKERS_AI =
  'The persona needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, which are not set.';
const MISSING_ANTHROPIC =
  'The persona needs ANTHROPIC_API_KEY, which is not set.';
const COULD_NOT_HELP = 'The persona could not help with that.';

const choiceAnswerSchema = z.object({ choice: z.string() });

type Run = NonNullable<Awaited<ReturnType<typeof findPersonaRun>>>;

/** A failed step, carried to the one place that turns it into an outcome. */
class Failed extends Error {
  override readonly name = 'Failed';

  constructor(
    readonly reason: string,
    readonly failure?: PersonaFailure,
  ) {
    super(reason);
  }
}

/**
 * The bounds with `keptMs` kept before the deadline: no rate limit is waited
 * out into it, so the tries that follow the wait can still finish.
 */
function keeping(bounds: PersonaCallBounds, keptMs: number): PersonaCallBounds {
  return { ...bounds, answerBy: bounds.answerBy - keptMs };
}

/**
 * Why the persona could not answer, as the agent and the run's persona row
 * show it: the provider's status and its own name for the failure, never its
 * sentence, which can name our account. The whole error stays the cause, for
 * the log and Sentry. Without a status the failure is our own sentence (the
 * request did not complete, the answer was unusable).
 */
function couldNotAnswer(
  model: string,
  error: ModelProviderError | PersonaProviderError,
): string {
  if (error.status === null)
    return `The persona could not answer: ${error.failure}.`;
  const status = String(error.status);
  return `The persona could not answer: ${model} answered ${
    error.code === null ? `HTTP ${status}` : `${status} ${error.code}`
  }.`;
}

export function createSimulationPersonaService(
  deps: SimulationPersonaDependencies,
): SimulationPersonaService {
  const now = deps.now ?? (() => new Date());

  /** Claude's structured answer, parsed by `schema`. */
  async function ask<T>(
    chooser: PersonaChooser,
    input: {
      readonly name: string;
      readonly system: string;
      readonly user: string;
      readonly schema: Readonly<Record<string, unknown>>;
      readonly nodeCount?: number;
    },
    schema: z.ZodType<T>,
    signal: AbortSignal | undefined,
    bounds: PersonaCallBounds,
    /** Kept before the deadline for this try and every model call after it. */
    keptMs: number,
  ): Promise<{ readonly data: T; readonly requestId: string | null }> {
    let text: string;
    let requestId: string | null;
    try {
      ({ text, requestId } = await chooser.ask({
        model: PERSONA_CHOICE_MODEL,
        system: input.system,
        user: input.user,
        answerSchema: { name: input.name, schema: input.schema },
        ...keeping(bounds, keptMs),
        ...(signal === undefined ? {} : { signal }),
      }));
    } catch (error: unknown) {
      if (error instanceof ModelProviderError) {
        throw new Failed(couldNotAnswer('Claude', error), error);
      }
      throw error;
    }
    const json = parseJson(text);
    if (!json.ok) {
      throw new Failed(
        `The persona could not answer: its ${input.name} answer was not valid JSON.`,
        new PersonaAnswerValidationError(
          `Persona ${input.name} answer was not valid JSON`,
          {
            question: input.name,
            issueKind: 'invalid_json',
            providerRequestId: requestId,
            ...(input.nodeCount === undefined
              ? {}
              : { nodeCount: input.nodeCount }),
          },
        ),
      );
    }
    const parsed = schema.safeParse(json.value);
    if (!parsed.success) {
      throw new Failed(
        `The persona could not answer: its ${input.name} answer did not match the expected schema.`,
        new PersonaAnswerValidationError(
          `Persona ${input.name} answer did not match the expected schema`,
          {
            question: input.name,
            issueKind: 'invalid_shape',
            providerRequestId: requestId,
            ...(input.nodeCount === undefined
              ? {}
              : { nodeCount: input.nodeCount }),
          },
        ),
      );
    }
    return { data: parsed.data, requestId };
  }

  /** Gemma's words, as the developer. */
  async function words(
    run: Run,
    question: SimulationPersonaQuestion,
    situation: string | undefined,
    signal: AbortSignal | undefined,
    bounds: PersonaCallBounds,
  ): Promise<{ text: string; call: PersonaCall }> {
    if (deps.chat === undefined) throw new Failed(MISSING_WORKERS_AI);
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let reply;
    try {
      reply = await deps.chat.reply({
        model: deps.model,
        system: personaSystem(run.prompt_text, DEFAULT_PERSONA_BRIEF),
        user: personaUser(question, situation, question.earlier),
        ...keeping(bounds, deps.lastTryMs.words),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error: unknown) {
      if (!(error instanceof PersonaProviderError)) throw error;
      throw new Failed(couldNotAnswer('Workers AI', error), error);
    }
    const call = {
      model: deps.model,
      durationMs: elapsed(),
      inputTokens: reply.inputTokens,
      outputTokens: reply.outputTokens,
    };
    const text = reply.text.trim();
    if (text === '') {
      throw new Failed('The persona could not answer: its reply was empty.');
    }
    return { text, call };
  }

  /**
   * The attempt's secrets, rebuilt the way the claim built them: the run
   * token minted again from the same inputs, the test key and password
   * decrypted again.
   */
  async function secretsOf(run: Run): Promise<string[]> {
    const token = mintSimulationRunToken({
      secret: deps.secrets.runTokenSecret,
      executionId: run.execution_id,
      provider: run.provider,
      ...(run.byok_provider_credential_id === null
        ? {}
        : { byokCredentialId: run.byok_provider_credential_id }),
      expiresAt: new Date(
        new Date(run.execution_started_at).getTime() +
          (run.time_budget_seconds + SIMULATION_RUN_TOKEN_MARGIN_SECONDS) *
            1000,
      ),
    });
    const built = await buildAssignments(
      {
        database: deps.database,
        snapshots: deps.secrets.snapshots,
        testCredentialKey: deps.secrets.testCredentialKey,
      },
      [
        {
          run,
          token,
          personaBaseUrl: simulationRunTokenBaseUrl({
            gatewayBaseUrl: deps.secrets.gatewayBaseUrl,
            token,
            suffix: '',
          }),
        },
      ],
    );
    const result = built.get(run.id);
    if (result === undefined || result instanceof AssignmentBuildError) {
      throw new Failed(
        COULD_NOT_HELP,
        result ?? new AssignmentBuildError(run.id, 'it was not rebuilt'),
      );
    }
    return [...result.secretValues];
  }

  /**
   * The action's record, before it is answered: reserve the
   * number and the row in one short transaction, write the object, and on a
   * failed write give the number up in its own transaction.
   */
  async function record(
    run: Run,
    file: Omit<SimulatedUserFile, 'n' | 'at'>,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    // The driver that asked has gone: no action may be recorded for it.
    if (signal?.aborted === true) throw new Failed(COULD_NOT_HELP);
    const records = deps.records;
    if (records === undefined) {
      throw new Failed(
        COULD_NOT_HELP,
        new SimulatedUserRecordError(
          "Recording the simulated user's action failed: the record store is not configured",
        ),
      );
    }
    // Each value as written and as JSON escapes it, since the file is JSON:
    // a password holding a quote or a backslash is stored escaped.
    const secrets = (await secretsOf(run)).flatMap((value) => [
      value,
      JSON.stringify(value).slice(1, -1),
    ]);
    const attempt = {
      orgId: run.org_id,
      workspaceId: run.workspace_id,
      runId: run.id,
      executionId: run.execution_id,
    };
    const at = now().toISOString();
    const reserved = await deps.database.transaction().execute(async (tx) => {
      await lockAttempt(tx, attempt);
      const n = nextFileNumber(await findSimulatedUserKeys(tx, attempt));
      const key = simulatedUserKey(run.id, run.execution_id, n);
      const bytes = await buffer(
        Readable.from([Buffer.from(JSON.stringify({ n, at, ...file }))]).pipe(
          markSecrets(secrets),
        ),
      );
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      await insertSimulatedUserArtifact(tx, {
        ...attempt,
        storageKey: key,
        byteCount: BigInt(bytes.byteLength),
        sha256,
      });
      return { key, bytes, sha256 };
    });
    try {
      await records.create({
        blobKey: blobKey(reserved.key),
        body: Readable.from([reserved.bytes]),
        integrity: blobIntegrity({
          sha256: reserved.sha256,
          byteCount: BigInt(reserved.bytes.byteLength),
        }),
        mediaType: 'application/json',
      });
    } catch (error: unknown) {
      // Whatever the store refused, no action may follow it: the persona
      // says it couldn't help. The number is given up only when nothing was
      // saved under it; a create can fail after the object is written (its
      // read-back), and the next action's bytes would then be refused there.
      const stored = await records.inspect({
        storageProfileId: records.profileId,
        blobKey: blobKey(reserved.key),
      });
      if (stored.state === 'absent') {
        await deps.database.transaction().execute((tx) =>
          deleteSimulatedUserArtifact(tx, {
            ...attempt,
            storageKey: reserved.key,
          }),
        );
      }
      throw new Failed(
        COULD_NOT_HELP,
        new SimulatedUserRecordError(
          "Recording the simulated user's action failed: the record store refused it",
          { cause: error },
        ),
      );
    }
  }

  async function answerQuestion(
    run: Run,
    question: SimulationPersonaQuestion,
    signal: AbortSignal | undefined,
    bounds: PersonaCallBounds,
  ): Promise<PersonaOutcome> {
    if (deps.chooser === undefined) {
      return { kind: 'unavailable', reason: MISSING_ANTHROPIC };
    }
    if (deps.chat === undefined) {
      return { kind: 'unavailable', reason: MISSING_WORKERS_AI };
    }
    // No run has an inbox or an email address, a sign-up run included: it
    // starts signed in like a test-account run, so no code from an email is
    // ever offered. A sign-up run's own address made a new account on the
    // product every run, and on our own product that looped into 70+
    // accounts.
    const offered: PersonaChoice[] = [
      'reply',
      'not_waiting',
      ...(run.browser_setup === null
        ? []
        : (['open_link', 'approve_consent'] as const)),
    ];
    const {
      data: { choice },
    } = await ask(
      deps.chooser,
      {
        name: 'choice',
        system: choiceSystem(offered),
        user: choiceUser(
          run.prompt_text,
          question,
          question.earlier === undefined ? {} : { earlier: question.earlier },
        ),
        schema: choiceSchema(offered),
      },
      choiceAnswerSchema.refine((answer) =>
        offered.includes(answer.choice as PersonaChoice),
      ),
      signal,
      bounds,
      // Gemma may write the words after the choice.
      deps.lastTryMs.choice + deps.lastTryMs.words,
    );
    const asked = { via: question.via, agentText: question.agentText };

    if (choice === 'not_waiting') return { kind: 'answered', reply: null };

    if (choice === 'approve_consent') {
      await record(
        run,
        {
          question: asked,
          choice,
          action: { kind: 'approve_consent' },
          message: null,
        },
        signal,
      );
      return {
        kind: 'answered',
        reply: 'Done.',
        action: { kind: 'approve_consent' },
      };
    }

    // With no inbox, no email ever arrives: the link is answered in words.
    const said = await words(
      run,
      question,
      choice === 'open_link' ? 'The email has not arrived yet.' : undefined,
      signal,
      bounds,
    );
    return { kind: 'answered', reply: said.text, call: said.call };
  }

  async function answerPage(
    page: SimulationPersonaPage,
    signal: AbortSignal | undefined,
    bounds: PersonaCallBounds,
  ): Promise<PersonaOutcome> {
    if (deps.chooser === undefined) {
      return { kind: 'unavailable', reason: MISSING_ANTHROPIC };
    }
    const numbers = new Set(page.page.nodes.map(({ n }) => n));
    const { data: answer, requestId } = await ask<SimulationPersonaPageAnswer>(
      deps.chooser,
      {
        name: page.purpose,
        system: PAGE_SYSTEM,
        user: pageUser(page.purpose, page.page),
        schema: pageSchema(page.purpose),
        nodeCount: page.page.nodes.length,
      },
      pageAnswerSchema(page.purpose),
      signal,
      bounds,
      deps.lastTryMs.choice,
    );
    if (
      'node' in answer &&
      answer.node === null &&
      page.acceptsNullNode !== true
    ) {
      throw new Failed(
        'The persona could not answer: no approval button was found on the page.',
      );
    }
    const named =
      'state' in answer
        ? []
        : 'node' in answer
          ? answer.node === null
            ? []
            : [answer.node]
          : [answer.login, answer.password, answer.submit];
    if (named.some((n) => !numbers.has(n))) {
      throw new Failed(
        'The persona could not answer: it named a node the page does not have.',
        new PersonaAnswerValidationError(
          `Persona ${page.purpose} named a node absent from the page`,
          {
            question: page.purpose,
            issueKind: 'absent_node',
            providerRequestId: requestId,
            nodeCount: page.page.nodes.length,
          },
        ),
      );
    }
    return { kind: 'page', answer };
  }

  /** A step's outcome, with a failed step as the outcome it names. */
  async function settled(
    step: () => Promise<PersonaOutcome>,
  ): Promise<PersonaOutcome> {
    try {
      return await step();
    } catch (error: unknown) {
      if (error instanceof Failed) {
        return {
          kind: 'failed',
          reason: error.reason,
          ...(error.failure ? { error: error.failure } : {}),
        };
      }
      throw error;
    }
  }

  return {
    async answer(executionId, request, signal, bounds) {
      const run = await findPersonaRun(deps.database, executionId);
      if (run === undefined) {
        // A setup agent's question has no one to answer it, and a setup
        // attempt has no browser to ask about a page. The end of a turn is
        // the agent finished, which no reply says.
        if (
          !('purpose' in request) &&
          deps.isSetupAttempt !== undefined &&
          (await deps.isSetupAttempt(executionId))
        )
          return {
            kind: 'answered',
            reply: request.via === 'tool' ? NO_ONE_TO_ASK : null,
          };
        return { kind: 'unknown_execution' };
      }
      return settled(() =>
        'purpose' in request
          ? answerPage(request, signal, bounds)
          : answerQuestion(run, request, signal, bounds),
      );
    },
    answerPage: (page, signal, bounds) =>
      settled(() => answerPage(page, signal, bounds)),
    async recordUnanswered(executionId) {
      const run = await findPersonaRun(deps.database, executionId);
      if (run === undefined) return;
      await recordPersonaFailure(deps.database, {
        orgId: run.org_id,
        workspaceId: run.workspace_id,
        runId: run.id,
        executionId: run.execution_id,
        at: now(),
      });
    },
  };
}

function pageAnswerSchema(
  purpose: SimulationPagePurpose,
): z.ZodType<SimulationPersonaPageAnswer> {
  if (purpose === 'login_fields') {
    return simulationPersonaLoginFieldsAnswerSchema;
  }
  if (purpose === 'consent_button') {
    return simulationPersonaConsentButtonAnswerSchema;
  }
  return simulationPersonaSignedInAnswerSchema;
}

/** A model's text as JSON, or `{ ok: false }` when it is not valid JSON. */
function parseJson(
  text: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return { ok: false };
    throw error;
  }
}
