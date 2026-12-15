import type { ModelAnswers, QuestionAnswer } from '@agentrail/agent-readiness';
import type { ReadinessProductTerm } from '@agentrail/contracts';
import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { EventContractError, invokedData } from '../../event-contract-error.js';
import {
  ASKED_LOOKUP_SOURCES,
  ReadinessScoringFailedError,
  SCAN_REPORTED,
  evidencePrefix,
  scanOf,
  scanReportedSchema,
  type AskOutcome,
  type CheckAnswerInputs,
  type ReadinessCheckAnswersService,
  type ReadinessCompanyCategoryService,
  type ReadinessLookupsService,
  type ReadinessScoringService,
  type ReadableSiteEvidence,
  type ReadinessSiteFactsService,
  type ReadinessSummaryService,
  type ScanRef,
} from '../../../modules/agent-readiness/index.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import type { SiteFactQuestionKey } from '../../../plugins/config.js';

/** How many times a step is tried after its first try fails. */
const RETRIES = 4;

/** Give a full task time to finish scoring before asking again. */
const SCORING_SLOT_WAIT = '30s';
/** After an hour of waiting, poll less often to keep the run's step count down. */
const SCORING_FAST_SLOT_WAITS = 120;
const SCORING_LONG_SLOT_WAIT = '10m';
/**
 * A full public scoring run has up to 29 steps before adding capacity waits.
 * Each wait adds a sleep and a new invocation, so 480 uses at most 989 of
 * Inngest's 1,000 steps. The sleeps cover 61 hours, excluding queue time.
 * If the task is still full, the hourly scoring sweep starts a fresh run.
 */
const SCORING_SLOT_WAITS_PER_RUN = 480;

/**
 * Steps of the scoring job at once, apart from the separately limited engine.
 * These mostly wait on a model, a registry or storage, so give them room to
 * prepare and finish scans while the five engine slots are occupied. At one
 * step at a time, 55 scans an hour scored while 130 were collected
 * (2026-11-20, a leaderboard import of 1,967 companies), so scans queued
 * for hours and the hourly job reported each as stalled.
 */
const SCORING_STEPS_AT_ONCE = 5;

/** A visitor's scan moves ahead of those queued in the 600 seconds before it. */
const VISITOR_PRIORITY = 'event.data.visitor == true ? 600 : 0';

/**
 * The engine's part of scoring a scan, invoked by the scoring job once the
 * site facts, check answers and lookups are written beside the evidence; it
 * reads them back from there, as a lookups file can be larger (850 KB) than
 * an invocation carries.
 *
 * Inngest admits five engine steps across the environment. Each task has its
 * own thread budget because Inngest can send several steps to the same task.
 * A saturated task returns `busy`, so the calling job can sleep and invoke
 * it again without spending an error retry. Storage or database trouble
 * uses the step's retry budget. An engine error, a missing
 * evidence file or the thread running out of memory is thrown as
 * `ReadinessScoringFailedError`, so Inngest stops at once and the failed-job
 * reporter sends it to Sentry. The scoring job then fails with it, and its
 * `onFailure` ends the scan failed.
 */
export function createReadinessScoringEngineFunction(
  inngest: Inngest,
  scoring: ReadinessScoringService,
) {
  return inngest.createFunction(
    {
      id: 'agent-readiness-scoring-engine',
      retries: RETRIES,
      concurrency: 5,
      priority: { run: VISITOR_PRIORITY },
    },
    async ({ event, step }) => {
      const parsed = scanReportedSchema.safeParse(invokedData(event.data));
      if (!parsed.success)
        throw new EventContractError(
          'Readiness scoring engine contract failed',
          { cause: parsed.error },
        );
      const scan = scanOf(parsed.data);
      return step.run('score', async () => {
        await withDatabaseErrorTranslation(() =>
          scoring.reached(scan, 'checks'),
        );
        const inputs = await scoring.readInputs(scan);
        const scored = await withDatabaseErrorTranslation(() =>
          scoring.score(scan, inputs),
        );
        // Thrown inside the step, so the thread's error stays its cause.
        if (scored.kind === 'failed')
          throw new ReadinessScoringFailedError(scored.error);
        return scored;
      });
    },
  );
}

interface ScoringServices {
  readonly scoring: ReadinessScoringService;
  readonly siteFacts: ReadinessSiteFactsService;
  readonly checkAnswers: ReadinessCheckAnswersService;
  readonly lookups: Readonly<Record<ScanRef['owner'], ReadinessLookupsService>>;
  readonly summary: Readonly<Record<ScanRef['owner'], ReadinessSummaryService>>;
  readonly companyCategory: ReadinessCompanyCategoryService;
}

/**
 * The scoring job and the engine's job it invokes, made together: the scoring
 * job invokes the engine by its id, so an API serving the one without the
 * other would fail every scan when it reached the engine.
 */
export function createReadinessScoringFunctions(
  inngest: Inngest,
  services: ScoringServices,
  telemetry: Telemetry,
) {
  const engine = createReadinessScoringEngineFunction(
    inngest,
    services.scoring,
  );
  return [
    engine,
    createReadinessScoringFunction(inngest, services, engine, telemetry),
  ] as const;
}

/**
 * Scores a finished scan, once, after its report has committed -- never
 * inside the report request. The event names a workspace's scan or a public
 * one (a leaderboard company's); a public scan's score is recorded with its
 * company's current score.
 *
 * First the site facts: code reads them from the evidence, then Clef answers
 * one closed question per fact left, a step each, and the answers are written
 * beside the evidence. Then the checks' own questions, the same way, when
 * the facts say the checks apply. Then the outside lookups: a model writes the main
 * product term the brand search adds to the company's name, then one step per source (web
 * search, Wikipedia, Wikidata, the registries, skills.sh), written
 * beside the evidence too. Then the engine scores, on a thread of its own, and
 * picks the facts the one-line summary may use; the model writes the summary
 * from those facts alone; for a public scan whose company still lacks a
 * category or a name of its own, a model reads the homepage for both; and the
 * score with its summary and the company's details (or the sign-in-required
 * ending) is recorded in one transaction.
 *
 * The model questions go where their routes say, by the scan's owner: a
 * workspace's scans keep the measured providers, and public scans -- the
 * leaderboard's -- go to Azure OpenAI (`READINESS_MODEL_ROUTES`). So the
 * lookups and the summary come per owner, differing only in their routes.
 *
 * The engine runs as a job of its own, five steps at a time across the
 * environment. The scoring job waits durably for capacity on a busy result;
 * the other steps run `SCORING_STEPS_AT_ONCE` at once. Storage or database
 * trouble is retried (`retries: 4`). A failure that cannot change on a
 * second try -- an engine error, a missing file, the thread running out of memory -- is
 * thrown as one of Inngest's `NonRetriableError`s
 * (`ReadinessEvidenceMissingError`, `ReadinessScoringFailedError`), so
 * Inngest stops at once and the failed-job reporter sends it to Sentry: the
 * engine's from the engine's job, which this one then fails with.
 *
 * A provider's failure on a site-fact or check question or a lookup is not
 * the scan's:
 * a non-retriable one is recorded at once, a retriable one is asked again and
 * recorded on the last attempt, as the question's or the source's cause, in
 * our own words; the checks that need it are couldn't-check. A setting a
 * provider needs that is not set is recorded the same way. Each one kept is
 * logged at `error` and reported, every time: no retry will fix it. The
 * summary's failure is handled the same way, and leaves the scan with its
 * score and no summary; the company question's leaves the company as it was.
 *
 * **A run that fails for good is handed to `onFailure`, which ends its scan
 * `failed` in our own sentence, its error logged.** Inngest starts that handler as a run of its own
 * once this run has failed, whatever failed it: a final error, retries that
 * ran out, or an API process that died during the step on every attempt and
 * so never got to say anything. A `catch` in this handler would cover only
 * the failures a living process reports, and a scan left `scoring` holds its
 * workspace's or company's one active place. A run Inngest never starts
 * (its executions cap, a lost event) never fails either: the hourly job
 * sends the scoring again of a scan still scoring an hour after its report,
 * and `singleton` skips that send while the scan's first run is alive.
 */
function createReadinessScoringFunction(
  inngest: Inngest,
  services: ScoringServices,
  engine: ReturnType<typeof createReadinessScoringEngineFunction>,
  telemetry: Telemetry,
) {
  const {
    scoring,
    siteFacts,
    checkAnswers,
    lookups: lookupsByOwner,
    summary: summaryByOwner,
    companyCategory,
  } = services;
  return inngest.createFunction(
    {
      id: 'agent-readiness-scoring',
      retries: RETRIES,
      concurrency: SCORING_STEPS_AT_ONCE,
      // One run per scan: a second send for a scan whose run is still
      // alive (queued, between steps, or retrying) is skipped, so it never
      // asks the models twice or rewrites the evidence beside a score. The
      // hourly job sends again a scan still scoring an hour on; `concurrency`
      // limits steps, not runs, so it cannot give this rule.
      singleton: { key: 'event.data.scanId', mode: 'skip' },
      // A visitor waits on the page for their scan: it moves ahead
      // of the scans queued in the 600 seconds before it. An event without
      // the field makes the expression invalid, which Inngest takes as 0.
      priority: { run: VISITOR_PRIORITY },
      triggers: [{ event: SCAN_REPORTED }],
      onFailure: async ({ event, error, step }) => {
        const parsed = scanReportedSchema.safeParse(event.data.event.data);
        if (!parsed.success)
          throw new EventContractError(
            'Readiness scoring failed for an event that names no scan',
            { cause: parsed.error },
          );
        const scan = scanOf(parsed.data);
        // The scan reads our own sentence; what went wrong is logged here,
        // and the failed-job reporter sends it to Sentry.
        inngest.logger.error(
          { err: error, scanId: scan.scanId },
          'Readiness scoring failed for good',
        );
        await step.run('record-failure', () =>
          withDatabaseErrorTranslation(() => scoring.recordFailure(scan)),
        );
      },
    },
    async ({ event, step, attempt }) => {
      const parsed = scanReportedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError('Readiness scoring contract failed', {
          cause: parsed.error,
        });
      const scan = scanOf(parsed.data);
      const prefix = evidencePrefix(scan);
      const lookups = lookupsByOwner[scan.owner];
      const summary = summaryByOwner[scan.owner];

      const evidence = await step.run('site-facts:read', async () => {
        if (
          !(await withDatabaseErrorTranslation(() =>
            scoring.isBeingScored(scan),
          ))
        )
          return null;
        // Each part of scoring is written as it begins, inside the step that
        // begins it, so the visitor's page shows where scoring is (a retried
        // step writes nothing new).
        await withDatabaseErrorTranslation(() =>
          scoring.reached(scan, 'product_facts'),
        );
        // A file the worker reported and storage does not have cannot appear
        // on a second try: `ReadinessEvidenceMissingError` stops the run.
        return siteFacts.read(prefix);
      });
      if (!evidence) return { kind: 'skipped' as const };

      /**
       * A failure kept as a value -- a provider's, or a setting that is not
       * set -- is one no retry will fix: logged at `error` and reported, every
       * time. A provider error's request id is among its own fields.
       */
      const keptFailure = (
        err: Error,
        context: Record<string, string>,
        message: string,
      ) => {
        inngest.logger.error({ err, ...context }, message);
        reportException(telemetry, err);
      };

      /** Asks one question; a failure kept as its cause is logged and reported. */
      const ask = (
        readable: ReadableSiteEvidence,
        key: SiteFactQuestionKey,
      ): Promise<QuestionAnswer> =>
        step.run(`site-facts:${key}`, async () => {
          const outcome: AskOutcome = await siteFacts.ask(
            key,
            readable,
            attempt >= RETRIES,
          );
          if (outcome.error)
            keptFailure(
              outcome.error,
              { question: key },
              'Readiness site-fact question failed',
            );
          return outcome.answer;
        });

      // Each question is its own step, so an answer is never asked again.
      const answers: { -readonly [K in keyof ModelAnswers]: QuestionAnswer } =
        {};
      const plan = siteFacts.plan(evidence);
      if (plan) {
        for (const key of plan.questions)
          answers[key] = await ask(plan.evidence, key);
        if (siteFacts.styleNeeded(plan, answers))
          answers.style = await ask(plan.evidence, 'style');
      }

      const facts = await step.run('site-facts:write', () =>
        siteFacts.write(prefix, evidence, answers),
      );

      // Then the checks' own questions, the same way, when the facts say the
      // checks apply: one step each, and the answers written beside the
      // evidence.
      const checkInputs: CheckAnswerInputs = {};
      const checkPlan = checkAnswers.plan(evidence, facts);
      if (checkPlan)
        for (const key of checkPlan.questions)
          checkInputs[key] = await step.run(
            `check-answers:${key}`,
            async () => {
              if (key === checkPlan.questions[0])
                await withDatabaseErrorTranslation(() =>
                  scoring.reached(scan, 'developer_checks'),
                );
              const outcome: AskOutcome = await checkAnswers.ask(
                key,
                checkPlan.evidence,
                attempt >= RETRIES,
              );
              if (outcome.error)
                keptFailure(
                  outcome.error,
                  { question: key },
                  'Readiness check question failed',
                );
              return outcome.answer;
            },
          );
      await step.run('check-answers:write', () =>
        checkAnswers.write(prefix, evidence, facts, checkInputs),
      );

      // Then the company, looked up outside its site, one source a step,
      // after the main product term the brand search adds to its name. Each
      // source's outcome is stored beside the evidence by its step, which
      // returns nothing: one answer can be larger than a step may return
      // (the MCP Registry's servers named "github" are over 5 MB). A source
      // a failed try already stored is not asked again, so the lookups file
      // holds the outcome that try stored. These steps' ids differ from the
      // ones that returned their answers (`lookup:<source>`, `lookup:npm-bin`,
      // `lookups:write`): a run started before the change replays those as
      // already done, so under the same ids nothing would be stored and the
      // run would fail reading it. Under new ids it runs them and stores. A
      // run that had already written the lookups file replays them too, and
      // finds it there: nothing is asked again or stored differently.
      const found = lookups.subject(evidence.site);
      let productTerm: ReadinessProductTerm | null = null;
      if ('subject' in found) {
        const term = await step.run('lookup:product-term', async () => {
          await withDatabaseErrorTranslation(() =>
            scoring.reached(scan, 'lookups'),
          );
          const outcome = await lookups.productTerm(
            found.subject,
            evidence,
            attempt >= RETRIES,
          );
          if (outcome.error)
            keptFailure(
              outcome.error,
              { question: 'product-term' },
              'Readiness product-term question failed',
            );
          return outcome.answer;
        });
        productTerm = term;
        const query = {
          ...found.subject,
          productTerm: term.status === 'written' ? term.term : null,
        };
        for (const source of ASKED_LOOKUP_SOURCES)
          await step.run(`lookup-store:${source}`, async () => {
            if (await lookups.isWritten(prefix)) return;
            if (await lookups.isKept(prefix, source)) return;
            const outcome = await lookups.look(
              source,
              query,
              attempt >= RETRIES,
            );
            if (outcome.error)
              keptFailure(outcome.error, { source }, 'Readiness lookup failed');
            await lookups.keep(prefix, source, outcome.answer);
          });
        await step.run('lookup-store:npm-bin', async () => {
          if (await lookups.isWritten(prefix)) return;
          if (await lookups.isKept(prefix, 'npm-bin')) return;
          const outcome = await lookups.npmBins(
            query,
            await lookups.kept(prefix, 'npm'),
            attempt >= RETRIES,
          );
          if (outcome.error)
            keptFailure(
              outcome.error,
              { source: 'npm-bin' },
              'Readiness lookup failed',
            );
          await lookups.keep(prefix, 'npm-bin', outcome.answer);
        });
      }
      await step.run('lookups:store', async () => {
        if (await lookups.isWritten(prefix)) return;
        await lookups.write(prefix, evidence.site, productTerm);
      });

      // The engine reads what the steps above wrote: their answers are
      // stored before it is invoked.
      const scoreWhenAvailable = async () => {
        const invokeEngine = (id: string) =>
          step.invoke(id, { function: engine, data: parsed.data });
        let result = await invokeEngine('score');
        for (let wait = 0; result.kind === 'busy'; wait += 1) {
          // Leave the scan scoring so the hourly sweep can start a new run.
          if (wait === SCORING_SLOT_WAITS_PER_RUN)
            return { kind: 'deferred' as const };
          // Each busy result is a completed invocation. A fresh step ID asks
          // the engine again instead of replaying that saved busy result.
          // eslint-disable-next-line no-await-in-loop
          await step.sleep(
            `score:wait-${String(wait)}`,
            wait < SCORING_FAST_SLOT_WAITS
              ? SCORING_SLOT_WAIT
              : SCORING_LONG_SLOT_WAIT,
          );
          // eslint-disable-next-line no-await-in-loop
          result = await invokeEngine(`score:after-wait-${String(wait)}`);
        }
        return result;
      };
      const outcome = await scoreWhenAvailable();
      if (outcome.kind === 'sign_in_required') {
        await step.run('record', () =>
          withDatabaseErrorTranslation(() => scoring.record(scan, outcome)),
        );
        return outcome;
      }
      if (outcome.kind !== 'scored') return outcome;

      // No layer with more than bonus points leaves nothing to write about.
      const { summaryFacts } = outcome;
      const written = summaryFacts
        ? await step.run('summary', async () => {
            await withDatabaseErrorTranslation(() =>
              scoring.reached(scan, 'summary'),
            );
            const result = await summary.write(
              summaryFacts,
              attempt >= RETRIES,
            );
            if (result.summary === null)
              keptFailure(result.error, {}, 'Readiness summary not written');
            return result.summary;
          })
        : null;
      // A public scan's company, named and categorised from its homepage
      // where it still lacks either.
      const company =
        scan.owner === 'public'
          ? await step.run('company', async () => {
              const result = await withDatabaseErrorTranslation(() =>
                companyCategory.ask(scan, evidence, attempt >= RETRIES),
              );
              if (result === null) return null;
              if (result.details === null) {
                if (result.error)
                  keptFailure(
                    result.error,
                    { question: 'company-category' },
                    'Readiness company category question failed',
                  );
                // The homepage could not be read: the scan already says why.
                else
                  inngest.logger.warn(
                    { cause: result.cause },
                    'Readiness company category not asked',
                  );
              }
              return result.details;
            })
          : null;
      const scored = {
        kind: 'scored' as const,
        score: outcome.score,
        summary: written,
        company,
      };
      await step.run('record', () =>
        withDatabaseErrorTranslation(() => scoring.record(scan, scored)),
      );
      return scored;
    },
  );
}
