import type { BrandAttemptKind, SimulationSurface } from '@agentrail/db';
import {
  NonRetriableError,
  StepError,
  type GetStepTools,
  type Inngest,
  type InngestFunction,
} from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { ORGANIZATION_RUNS_STOPPED } from '../../../modules/auth-sync-operations/index.js';
import type { AttemptService } from '../../../modules/brand-vaults/attempts/index.js';
import {
  ATTEMPT_REPORTED,
  attemptRequested,
  gettingInRequested,
  keysRequested,
  type GettingInEnded,
} from '../../../modules/brand-vaults/attempts/attempt-events.js';
import type { DiscoveryService } from '../../../modules/brand-vaults/attempts/discovery-service.js';
import {
  ATTEMPTS_REQUESTED,
  attemptsRequestedSchema,
  attemptsSettledEvent,
  type AttemptsRequested,
} from '../../../modules/brand-vaults/attempts/discovery-events.js';
import {
  pairKey,
  type ExploreTarget,
} from '../../../modules/brand-vaults/attempts/attempts-due.js';
import type {
  Candidate,
  CompanyContext,
  EntityRef,
} from '../../../modules/brand-vaults/research/candidate.js';
import type { ResearchService } from '../../../modules/brand-vaults/research/research-service.js';
import { RESEARCH_FAILED_CAUSE } from '../../../modules/brand-vaults/research/research-service.js';
import {
  RESEARCH_ENDED,
  type ResearchEnded,
} from '../../../modules/brand-vaults/version-events.js';
import type { Telemetry } from '../../../observability/reporter.js';
import type { BrandDiscoveryRole } from '../../../plugins/config.js';
import type { BrandVaultModels } from '../../../ports/brand-vault-model.js';
import { spendFor, type SpendAttribution } from '../../../ports/model-spend.js';
import { EventContractError } from '../../event-contract-error.js';
import { researchRunRowId } from './research.js';
import {
  listLineJobs,
  resolveNames,
  understandingAsks,
} from './research-understanding.js';

/**
 * Brand discovery: one run per `attempts.requested`, after
 * research publishes, a login is stored, or a job is asked for. It asks
 * getting in and keys to run, explores the surfaces it can get into, lists
 * the jobs seen inside the web app, attempts each due job on each surface in
 * the mix's order, weighs what the attempts found in a scoped decide, and
 * sends `attempts.settled` in every ending it reaches. It never sends
 * `version.published`: generation starts on `attempts.settled` alone.
 *
 * No lock on the run: every collision is one at a time by its own
 * row (`open` answers `held`), and what is due is read from the rows before
 * each open, so two runs drain one due list without doing a piece twice.
 * Every step returns plain JSON: no date or secret crosses one.
 */

/** Getting in failed for good: nothing after it can start. */
export class BrandVaultGettingInFailedError extends NonRetriableError {
  override readonly name = 'BrandVaultGettingInFailedError';
}

/** The scoped runs' names: before attempts (what exploring found) and after. */
const SCOPED_RUNS = ['explored', 'attempted'] as const;
type ScopedRun = (typeof SCOPED_RUNS)[number];

/**
 * A scoped run's row id, derived from the discovery run's id and its name,
 * so `onFailure` and the cancelled handler find it as research finds its own.
 */
export function scopedRunRowId(inngestRunId: string, name: ScopedRun): string {
  return researchRunRowId(`${inngestRunId}:discovery:${name}`);
}

/**
 * Ends both scoped rows a discovery run may have opened, as a failed run's,
 * and tells waiting research runs: the run's failure handler and its
 * cancelled handler both end this way. A row that was never opened matches
 * nothing. When the run had already published a version, `attempts.settled`
 * carries it: the attempts that settled are real and workflows can be
 * written from them; when it published nothing, nothing is sent.
 */
export async function endScopedRuns(
  step: GetStepTools<Inngest.Any>,
  research: Pick<ResearchService, 'failRun' | 'versionPublishedDuring'>,
  scope: { readonly orgId: string; readonly workspaceId: string },
  inngestRunId: string,
): Promise<void> {
  const published = await step.run('published-version', async () => ({
    versionId:
      (await withDatabaseErrorTranslation(() =>
        research.versionPublishedDuring(
          scope,
          SCOPED_RUNS.map((name) => scopedRunRowId(inngestRunId, name)),
        ),
      )) ?? null,
  }));
  for (const name of SCOPED_RUNS) {
    const runId = scopedRunRowId(inngestRunId, name);
    // One after another: each row's end before its wake-up.
    // eslint-disable-next-line no-await-in-loop
    await step.run(`fail-run-${name}`, () =>
      withDatabaseErrorTranslation(() =>
        research.failRun({ ...scope, runId }, RESEARCH_FAILED_CAUSE),
      ),
    );
    const ended: ResearchEnded = { schemaVersion: 1, ...scope, runId };
    // eslint-disable-next-line no-await-in-loop
    await step.sendEvent(`send-ended-${name}`, {
      name: RESEARCH_ENDED,
      data: ended,
    });
  }
  if (published.versionId !== null)
    await step.sendEvent(
      'send-settled',
      attemptsSettledEvent({ ...scope, versionId: published.versionId }),
    );
}

/** How long a run waits on research's end before it checks again. */
const RUN_WAIT = '1h';

export function createBrandVaultDiscoveryFunction(
  inngest: Inngest,
  input: {
    readonly research: ResearchService;
    readonly discovery: DiscoveryService;
    readonly attempts: AttemptService;
    readonly attemptFunction: InngestFunction.Any;
    readonly gettingInFunction: InngestFunction.Any;
    readonly keysFunction: InngestFunction.Any;
    /**
     * The job lister and resolve questions' adapters, recording their spend
     * against `spend`.
     */
    readonly modelsFor: (spend: SpendAttribution) => BrandVaultModels;
    readonly telemetry: Telemetry;
    /** How long a held row is waited for: the longest budget and two margins. */
    readonly heldWaitMs: number;
  },
) {
  const { research, discovery, attempts } = input;
  const db = <T>(work: () => Promise<T>) => withDatabaseErrorTranslation(work);

  return inngest.createFunction(
    {
      id: 'brand-vault-discovery',
      retries: 4,
      triggers: [{ event: ATTEMPTS_REQUESTED }],
      cancelOn: [
        {
          event: ORGANIZATION_RUNS_STOPPED,
          if: 'async.data.orgId == event.data.orgId',
        },
      ],
      // Research's two: at most four runs' steps at once, one step per
      // workspace at a time, so a due read and its open never interleave
      // with another run's for the same workspace. A waiting run holds no
      // slot.
      concurrency: [{ limit: 4 }, { limit: 1, key: 'event.data.workspaceId' }],
      onFailure: async ({ event, step }) => {
        const parsed = attemptsRequestedSchema.safeParse(
          (event.data.event as { data: unknown }).data,
        );
        // A request that failed its contract opened nothing.
        if (!parsed.success) return;
        const { orgId, workspaceId } = parsed.data;
        await endScopedRuns(
          step,
          research,
          { orgId, workspaceId },
          event.data.run_id,
        );
      },
    },
    async ({ event, step, runId }) => {
      const parsed = attemptsRequestedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError('Discovery contract failed', {
          cause: parsed.error,
        });
      const request: AttemptsRequested = parsed.data;
      const scope = { orgId: request.orgId, workspaceId: request.workspaceId };
      const only = request.scope.kind === 'job' ? request.scope : undefined;
      // Asked before any run row is opened, so recorded against none.
      const models = input.modelsFor(spendFor.discoveryQuestion(scope));
      const asks = understandingAsks({
        inngest,
        step,
        telemetry: input.telemetry,
      });
      let versionId: string | null = null;

      /**
       * Opens one attempt and runs it. `held`: waits for the holder's
       * report, then answers undefined, so the caller reads what is due
       * again. A run that failed for good is logged; its own `onFailure`
       * ended the row as ours, which makes it due again.
       */
      const openAndRun = async (
        id: string,
        attempt: {
          readonly kind: BrandAttemptKind;
          readonly role: BrandDiscoveryRole;
          readonly productKey: string | null;
          readonly capabilityKey: string | null;
          readonly surface: SimulationSurface;
        },
      ): Promise<string | undefined> => {
        const opened = await step.run(`${id}:open`, () =>
          db(() => attempts.open(scope, attempt, runId)),
        );
        if (opened.kind === 'held') {
          await step.waitForEvent(`${id}:held`, {
            event: ATTEMPT_REPORTED,
            timeout: input.heldWaitMs,
            if: `async.data.attemptId == '${opened.by}'`,
          });
          return undefined;
        }
        try {
          await step.invoke(id, {
            function: input.attemptFunction,
            data: attemptRequested({
              ...scope,
              attemptId: opened.attemptId,
              parentRunId: runId,
            }),
          });
        } catch (error: unknown) {
          if (!(error instanceof StepError)) throw error;
          inngest.logger.error(
            { err: error, attemptId: opened.attemptId },
            "a discovery attempt's run failed",
          );
        }
        return opened.attemptId;
      };

      /**
       * Getting in, invoked; a run that failed for good ends discovery. Only
       * the first research's discovery may make the account: a refresh or a
       * later ask signs in with the login we hold, and the mid-run getting
       * in again only renews a login that signed out.
       */
      const getIn = async (id: string): Promise<GettingInEnded | undefined> => {
        try {
          return (await step.invoke(id, {
            function: input.gettingInFunction,
            data: gettingInRequested({
              ...scope,
              reason: 'discovery',
              canSignUp:
                id === 'getting-in' && request.reason === 'first_publish',
              parentRunId: runId,
            }),
          })) as GettingInEnded;
        } catch (error: unknown) {
          if (!(error instanceof StepError)) throw error;
          if (id === 'getting-in')
            throw new BrandVaultGettingInFailedError(
              'Discovery stopped: getting in failed for good',
              { cause: error },
            );
          inngest.logger.error(
            { err: error },
            "discovery's second getting in failed",
          );
          return undefined;
        }
      };

      /**
       * A scoped decide: a research run row with trigger
       * `attempts`, waiting while another research run of the workspace is
       * in progress; every unweighed ended row with a result, plus what the
       * inside job lister found; publish; end. Opens nothing when there is
       * nothing to weigh.
       */
      const weigh = async (
        name: ScopedRun,
        found: {
          readonly candidates: readonly Candidate[];
          readonly sameAs: readonly (readonly [string, EntityRef])[];
          /** The web-app explores whose every line the inside lister answered. */
          readonly listedExplores: readonly string[];
        },
      ) => {
        const pending = await step.run(`unweighed-${name}`, () =>
          db(() => discovery.hasUnweighed(scope)),
        );
        if (!pending && found.candidates.length === 0) return;
        let started:
          | { readonly company: CompanyContext; readonly rowId: string }
          | undefined;
        for (let check = 0; started === undefined; check += 1) {
          const suffix = check === 0 ? '' : `-${String(check)}`;
          // Sequential: each check follows the wait before it.
          // eslint-disable-next-line no-await-in-loop
          const begun = await step.run(`begin-${name}${suffix}`, () =>
            db(async () => {
              // The row id travels in the step's own output, so every
              // later step of this decide reads the row its begin wrote.
              const rowId = scopedRunRowId(runId, name);
              const outcome = await research.beginAttempts(scope, rowId, runId);
              return outcome.kind === 'started'
                ? { ...outcome, rowId }
                : outcome;
            }),
          );
          if (begun.kind === 'started') started = begun;
          else
            // eslint-disable-next-line no-await-in-loop
            await step.waitForEvent(`wait-run-ended-${name}-${String(check)}`, {
              event: RESEARCH_ENDED,
              timeout: RUN_WAIT,
              if: `async.data.workspaceId == '${scope.workspaceId}'`,
            });
        }
        const { company: context, rowId } = started;
        await step.run(`decide-${name}`, () =>
          db(async () => {
            const weighing = await discovery.weigh(
              scope,
              context,
              found.listedExplores,
            );
            await research.decide(scope, {
              company: context,
              candidates: [...found.candidates, ...weighing.candidates],
              sameAs: found.sameAs,
              topProduct: null,
              checked: weighing.checked,
              // Not a full run: no source is retired by "no longer read",
              // so only attempt-sourced values can be.
              reads: null,
              ownPageUnread: false,
              researchRunId: rowId,
              answered: [],
              listedJobs: [],
              packages: [],
              namedInOwnDocs: [],
              verifiedCompetitorDomains: [],
              homepageUrls: [],
              competitorHomepageNames: [],
              weighedAttemptIds: weighing.attemptIds,
            });
          }),
        );
        const published = await step.run(`publish-${name}`, () =>
          db(() => research.publish(scope, rowId)),
        );
        if (published.kind === 'published') versionId = published.versionId;
        await step.run(`end-${name}`, () =>
          db(() => research.endRun({ ...scope, runId: rowId }, [])),
        );
        const ended: ResearchEnded = {
          schemaVersion: 1,
          ...scope,
          runId: rowId,
        };
        await step.sendEvent(`send-ended-${name}`, {
          name: RESEARCH_ENDED,
          data: ended,
        });
      };

      // A: getting in, always (a state check when the state is good). Its
      // overall state is not a gate: one line refused makes it refused, and
      // the line that got in must still get keys and explores. Each later
      // step is gated per line on its own: keys pick only lines with a
      // signed-in login, a web-app explore needs
      // its line's signed-in browser, an MCP explore that signs in needs its
      // line's saved login.
      await getIn('getting-in');

      // B: keys; for one job, only when its surface has none.
      const wantsKeys =
        only === undefined ||
        !(await step.run('job-access', () =>
          db(() => discovery.hasAccess(scope, only.productKey, only.surface)),
        ));
      if (wantsKeys) {
        try {
          await step.invoke('keys', {
            function: input.keysFunction,
            data: keysRequested({ ...scope, parentRunId: runId }),
          });
        } catch (error: unknown) {
          // Access is read later, through `attemptAccess`: a keys run that
          // failed for good leaves those surfaces without a key.
          if (!(error instanceof StepError)) throw error;
          inngest.logger.error({ err: error }, "discovery's keys run failed");
        }
      }

      // C: explores, one at a time (every explore is in the lane).
      const explored: string[] = [];
      if (only === undefined) {
        const opened: ExploreTarget[] = [];
        // Each round reads what is due after the round before.
        /* eslint-disable no-await-in-loop */
        for (let round = 0; ; round += 1) {
          const due = await step.run(`due-explores-${String(round)}`, () =>
            db(() => discovery.dueExplores(scope, opened)),
          );
          const [next] = due;
          if (next === undefined) break;
          const attemptId = await openAndRun(`explore-${String(round)}`, {
            kind: 'explore',
            role: 'explorer',
            productKey: next.productKey,
            capabilityKey: null,
            surface: next.surface,
          });
          if (attemptId !== undefined) {
            opened.push({ productKey: next.productKey, surface: next.surface });
            explored.push(attemptId);
          }
        }
        /* eslint-enable no-await-in-loop */
      }

      // D, E, and the first scoped decide: the jobs seen inside get their
      // job facts and a published version before any of their pairs is
      // opened (2026-11-21), so `jobWordsOf` has their words.
      let inside: {
        candidates: Candidate[];
        sameAs: [string, EntityRef][];
        listedExplores: string[];
      } = { candidates: [], sameAs: [], listedExplores: [] };
      if (explored.length > 0) {
        const { company, lines, complete } = await step.run(
          'inside-lines',
          () =>
            db(async () => ({
              company: await discovery.company(scope),
              ...(await discovery.insideLines(scope, explored)),
            })),
        );
        const listed = await Promise.all(
          lines.map((line) =>
            listLineJobs(asks, {
              id: `inside-job-lister:${line.product.key}`,
              models,
              company,
              product: line.product,
              otherLines: line.otherLines,
              understanding: line.understanding,
              keyedSurfaces: line.keyedSurfaces,
              sources: () =>
                discovery.insideSources(scope, explored, line.product.key),
            }),
          ),
        );
        const candidates = listed.flatMap((read) => read?.candidates ?? []);
        inside = {
          // Only when the lister answered for every line the explores'
          // documents reach do those explores retire what they no longer
          // show: a dropped or failed lister restated nothing.
          listedExplores:
            complete && listed.every((read) => read !== null) ? explored : [],
          candidates,
          sameAs:
            candidates.length === 0
              ? []
              : await resolveNames(asks, {
                  models,
                  research,
                  db,
                  scope,
                  company,
                  candidates,
                }),
        };
      }
      await weigh('explored', inside);

      // F: attempts in the mix's order. Each round opens the first due pair
      // in the lane and every due pair outside it, and runs them together.
      const attempted: string[] = [];
      let again: string[] = [];
      let renewed = false;
      /* eslint-disable no-await-in-loop */
      for (let round = 0; ; round += 1) {
        const due = await step.run(`due-pairs-${String(round)}`, () =>
          db(() =>
            discovery.duePairs(scope, {
              ...(only === undefined
                ? {}
                : {
                    only: {
                      productKey: only.productKey,
                      capabilityKey: only.capabilityKey,
                      surface: only.surface,
                    },
                  }),
              regenerate: request.reason === 'regenerate',
              attemptedThisRun: attempted,
              again,
            }),
          ),
        );
        const lane = due.find((pair) => pair.usesBrowserSession);
        const batch = [
          ...(lane === undefined ? [] : [lane]),
          ...due.filter((pair) => !pair.usesBrowserSession),
        ];
        if (batch.length === 0) break;
        const ids = await Promise.all(
          batch.map((pair, index) =>
            openAndRun(`attempt-${String(round)}-${String(index)}`, {
              kind: 'job',
              role: 'attemptAgent',
              productKey: pair.productKey,
              capabilityKey: pair.capabilityKey,
              surface: pair.surface,
            }),
          ),
        );
        const ran = batch.filter((_, index) => ids[index] !== undefined);
        attempted.push(...ran.map(pairKey));
        const ranKeys = new Set(ran.map(pairKey));
        again = again.filter((key) => !ranKeys.has(key));
        // A stale sign-in: getting in renews it once per run, and
        // each pair it signed out is attempted once more; a second sign-out
        // stands.
        if (!renewed) {
          const signedOut = await step.run(`signed-out-${String(round)}`, () =>
            db(() =>
              discovery.signedOut(
                scope,
                ids.filter((id) => id !== undefined),
              ),
            ),
          );
          if (signedOut.length > 0) {
            renewed = true;
            // Each pair it signed out is tried again only where its access
            // is usable once more (the due read checks it, line by line):
            // the overall state is no gate here either.
            if ((await getIn('getting-in-again')) !== undefined)
              again = signedOut;
          }
        }
      }
      /* eslint-enable no-await-in-loop */

      // G, H: the second scoped decide and its publish.
      await weigh('attempted', {
        candidates: [],
        sameAs: [],
        listedExplores: [],
      });

      // I: one event, every time.
      await step.sendEvent(
        'send-settled',
        attemptsSettledEvent({ ...scope, versionId }),
      );
      return {
        versionId,
        explored: explored.length,
        attempted: attempted.length,
      };
    },
  );
}
