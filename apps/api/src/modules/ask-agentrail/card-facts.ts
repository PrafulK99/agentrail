import {
  simulationScenarioRunRequestSchema,
  type ApprovalCardSpend,
  type ScenarioWriteRequest,
  type SimulationCadence,
  type SimulationRunSummaryCounts,
} from '@agentrail/contracts';

import type { OrganizationAccessContext } from '../../access/access-context-service.js';
import { ConflictError, InvariantViolationError } from '../../errors/index.js';
import { runNowRefusalMessage } from '../simulations/index.js';
import {
  workspaceResolver,
  type AgentToolServices,
} from '../agent-tools/tool-kit.js';
import { SURFACE_WORDS } from './words.js';

/**
 * What a card shows beside the input it will run with, read when the card is
 * made and kept on it, because after Approve the record has changed:
 *
 * - `before`: an edit's current values of exactly the fields it sets, so the card can show only what
 *   changes;
 * - `spend`: run now's one run, its agent model, and the measured average
 *   spend of one run of that agent model in the workspace over the last 30
 *   days; for a schedule change that adds runs, the
 *   runs it adds each day or week on each agent model, with the same
 *   measured spend of one run. Never a projected total.
 * - `labels`: the names of the ids and keys a scenario or workflow write
 *   carries (its topic, workflow, agent models, product, competitor), so the
 *   card names what it changes instead of showing ids.
 *
 * An operation with neither returns `{}` and its card shows its input, as
 * every card did before. A run now that cannot start is refused instead, in
 * words, and gets no card.
 */

export interface CardFacts {
  readonly before?: Record<string, unknown>;
  readonly spend?: ApprovalCardSpend;
  /** A run-now card's scenario and agent model by name; the input keeps the ids. */
  readonly names?: { readonly scenario: string; readonly agentModel: string };
  /** An edit's record by name: a scenario edit's ask, as it stands. */
  readonly subject?: string;
  /** The names of the tag ids an edit's input and before carry. */
  readonly tagNames?: Readonly<Record<string, string>>;
  /** By field, what each id or key in the input and before reads as. */
  readonly labels?: CardLabels;
}

export type CardLabels = Readonly<
  Record<string, Readonly<Record<string, string>>>
>;

export type CardFactsOutcome =
  | { readonly kind: 'facts'; readonly facts: CardFacts }
  | { readonly kind: 'refused'; readonly message: string };

export type CardFactsReader = (
  context: OrganizationAccessContext,
  tool: string,
  input: Record<string, unknown>,
) => Promise<CardFactsOutcome>;

const facts = (value: CardFacts): CardFactsOutcome => ({
  kind: 'facts',
  facts: value,
});

/** How far back the measured spend per run looks. */
export const SPEND_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The fields an edit sets, from its input: no workspace, id or base fields. */
function setFields(
  input: Record<string, unknown>,
  ignored: readonly string[],
): string[] {
  return Object.keys(input).filter(
    (key) =>
      key !== 'workspaceId' &&
      !ignored.includes(key) &&
      input[key] !== undefined,
  );
}

function pick(
  values: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(keys.map((key) => [key, values[key] ?? null]));
}

export function createCardFacts(
  services: AgentToolServices,
  now: () => Date = () => new Date(),
): CardFactsReader {
  const workspaceOf = workspaceResolver(services.context);

  return async (context, tool, input) => {
    if (tool === 'simulations_run_scenario') return runSpend(context, input);
    return facts(
      (await namedWriteFacts(context, tool, input)) ??
        (await editFacts(context, tool, input)),
    );
  };

  /**
   * A scenario write's or a new workflow's facts: an edit's before and ask,
   * the names of its tags, and the labels of the ids and keys it carries.
   * Null for every other tool.
   */
  async function namedWriteFacts(
    context: OrganizationAccessContext,
    tool: string,
    input: Record<string, unknown>,
  ): Promise<CardFacts | null> {
    switch (tool) {
      case 'simulations_update_scenario': {
        // The edit carries the state it was made from; that is its before.
        // The tool's input schema made it a whole scenario write.
        const base = input.baseState as ScenarioWriteRequest;
        const workspaceId = await workspaceOf(context, input);
        const ids = new Set([
          ...base.tagIds,
          ...(input.tagIds as readonly string[]),
        ]);
        const [tagNames, labels] = await Promise.all([
          ids.size === 0 ? null : tagNamesOf(context, workspaceId, ids),
          scenarioLabels(context, workspaceId, [base, input]),
        ]);
        return {
          before: pick(
            base,
            setFields(input, ['scenarioId', 'baseVersionId', 'baseState']),
          ),
          subject: base.ask,
          ...(tagNames === null ? {} : { tagNames }),
          labels,
        };
      }
      case 'simulations_create_scenario': {
        // The tool's input schema made it a whole scenario write.
        const workspaceId = await workspaceOf(context, input);
        const ids = new Set(input.tagIds as readonly string[]);
        const [tagNames, labels] = await Promise.all([
          ids.size === 0 ? null : tagNamesOf(context, workspaceId, ids),
          scenarioLabels(context, workspaceId, [input]),
        ]);
        return { ...(tagNames === null ? {} : { tagNames }), labels };
      }
      case 'evaluations_create_workflow': {
        if (typeof input.productKey !== 'string') return {};
        const choices = await scenarioChoices(
          context,
          await workspaceOf(context, input),
        );
        if (choices === null) return {};
        return {
          labels: {
            productKey: only(
              choices.products.map(({ key, name }) => [key, name] as const),
              [input.productKey],
            ),
          },
        };
      }
      case 'brand_add_competitor': {
        if (typeof input.competesWithEntityId !== 'string') return {};
        const vault = await services.brandVaults.get(
          context,
          await workspaceOf(context, input),
        );
        const entity = vault.entities.find(
          (candidate) => candidate.id === input.competesWithEntityId,
        );
        const name = entity?.facts.find(
          (fact) =>
            fact.attribute === 'name' && typeof fact.value.text === 'string',
        )?.value.text;
        if (typeof name !== 'string') return {};
        return {
          labels: {
            competesWithEntityId: { [input.competesWithEntityId]: name },
          },
        };
      }
      default:
        return null;
    }
  }

  async function editFacts(
    context: OrganizationAccessContext,
    tool: string,
    input: Record<string, unknown>,
  ): Promise<CardFacts> {
    switch (tool) {
      case 'evaluations_update_workflow': {
        const workflow = await services.workflows.get(context, {
          workspaceId: await workspaceOf(context, input),
          workflowId: input.workflowId as string,
        });
        const version = workflow.versions.find(
          (candidate) => candidate.id === input.baseVersionId,
        );
        // An edit from a version that is not the newest is refused when it
        // runs; with no version to compare, the card shows the input.
        if (!version) return {};
        return {
          before: pick(
            {
              title: workflow.title,
              productKey: workflow.productKey,
              brandVaultVersionId: version.brandVaultVersionId,
              content: version.content,
              starterRepositoryId: version.starterRepositoryId,
              productStart: version.productStart,
              browser: version.browser,
            },
            setFields(input, ['workflowId', 'baseVersionId']),
          ),
        };
      }
      case 'simulations_update_settings': {
        const workspaceId = await workspaceOf(context, input);
        const settings = await services.simulations.settings.get(
          context,
          workspaceId,
        );
        const spend = await scheduleSpend(context, workspaceId, settings, {
          // The tool's input schema made both, when given, valid settings.
          samples: (input.samples as number | undefined) ?? settings.samples,
          cadence:
            (input.cadence as SimulationCadence | undefined) ??
            settings.cadence,
        });
        return {
          before: pick(settings, setFields(input, [])),
          ...(spend === null ? {} : { spend }),
        };
      }
      case 'readiness_update_settings': {
        const readiness = services.readiness;
        if (!readiness)
          throw new InvariantViolationError(
            'A readiness card was made where readiness does not run',
          );
        const settings = await readiness.settings.read(
          context,
          await workspaceOf(context, input),
        );
        // A stored URL carries its id; the edit sends kind and url only.
        const urls = settings.urls.map(({ kind, url }) => ({ kind, url }));
        return { before: pick({ ...settings, urls }, setFields(input, [])) };
      }
      default:
        return {};
    }
  }

  /**
   * What the ids and keys of these scenario writes read as, by field: the
   * topic's name, the workflow's title and surface, each agent model as agent · model,
   * the product's and the competitor's names. Only the values the writes
   * carry are kept on the card.
   */
  async function scenarioLabels(
    context: OrganizationAccessContext,
    workspaceId: string,
    writes: readonly Record<string, unknown>[],
  ): Promise<CardLabels> {
    const values = (field: string) =>
      writes.flatMap((write) => {
        const value = write[field];
        if (typeof value === 'string') return [value];
        return Array.isArray(value)
          ? value.filter((item): item is string => typeof item === 'string')
          : [];
      });
    const [topics, choices] = await Promise.all([
      services.topics.names(context, workspaceId, [
        ...new Set(values('topicId')),
      ]),
      scenarioChoices(context, workspaceId),
    ]);
    if (choices === null) return { topicId: topics };
    return {
      topicId: topics,
      // As the scenario form names a workflow: one job is a workflow per
      // surface, all of one title.
      workflowId: only(
        choices.workflows.map(
          ({ id, title, surface }) =>
            [
              id,
              surface === null ? title : `${title} · ${SURFACE_WORDS[surface]}`,
            ] as const,
        ),
        values('workflowId'),
      ),
      agentModelIds: only(
        choices.agentModels.map(
          ({ id, agent, model }) => [id, `${agent} · ${model}`] as const,
        ),
        values('agentModelIds'),
      ),
      productKey: only(
        choices.products.map(({ key, name }) => [key, name] as const),
        values('productKey'),
      ),
      competitorKey: only(
        choices.competitors.map(({ key, name }) => [key, name] as const),
        values('competitorKey'),
      ),
    };
  }

  /**
   * The workspace's scenario choices, named from its published Brand Vault;
   * null before one is published. A scenario or workflow write is refused
   * then when it runs, so its card shows the ids it carries.
   */
  async function scenarioChoices(
    context: OrganizationAccessContext,
    workspaceId: string,
  ) {
    try {
      return await services.scenarios.options(context, workspaceId);
    } catch (error: unknown) {
      if (error instanceof ConflictError) return null;
      throw error;
    }
  }

  /** The workspace's names for these tag ids. */
  function tagNamesOf(
    context: OrganizationAccessContext,
    workspaceId: string,
    ids: ReadonlySet<string>,
  ): Promise<Record<string, string>> {
    return services.tags.names(context, workspaceId, [...ids]);
  }

  async function runSpend(
    context: OrganizationAccessContext,
    input: Record<string, unknown>,
  ): Promise<CardFactsOutcome> {
    const workspaceId = await workspaceOf(context, input);
    // The tool's input schema made both canonical ids. A card saved before
    // the MCP setting was an input has none: the contract's default fills it.
    const preview = await services.simulations.runNow.preview(
      context,
      workspaceId,
      {
        scenarioId: input.scenarioId as string,
        agentModelId: input.agentModelId as string,
        mcpSetting: simulationScenarioRunRequestSchema.shape.mcpSetting.parse(
          input.mcpSetting,
        ),
      },
    );
    if (preview.kind !== 'ready')
      return { kind: 'refused', message: runNowRefusalMessage(preview) };
    const measured = await measuredPerRun(context, workspaceId);
    const { agentModel, ask } = preview;
    return facts({
      names: {
        scenario: ask,
        agentModel: `${agentModel.agent} · ${agentModel.model}`,
      },
      spend: {
        days: SPEND_DAYS,
        pairs: [
          {
            agent: agentModel.agent,
            model: agentModel.model,
            runs: 1,
            ...perRunOf(measured, agentModel.agent_model_id),
          },
        ],
      },
    });
  }

  /**
   * What a change of the schedule's samples or cadence adds: for
   * each agent model the schedule runs scenarios on, the runs it adds each
   * period, with the same measured spend of one run as run now. A period is
   * the cadence's own when it stays, else a week, the period both cadences
   * share. Null when the change adds no runs: lowering the samples or
   * running less often spends less, and that card shows no spend.
   */
  async function scheduleSpend(
    context: OrganizationAccessContext,
    workspaceId: string,
    before: ScheduleSettings,
    after: ScheduleSettings,
  ): Promise<ApprovalCardSpend | null> {
    const every =
      before.cadence === after.cadence ? periodOf(after.cadence) : 'week';
    const added = runsEach(after, every) - runsEach(before, every);
    if (added <= 0) return null;
    const scheduled = await services.simulations.settings.scheduledPairs(
      context,
      workspaceId,
    );
    if (scheduled.length === 0) return null;
    const measured = await measuredPerRun(context, workspaceId);
    return {
      days: SPEND_DAYS,
      every,
      pairs: scheduled.map((pair) => ({
        agent: pair.agent,
        model: pair.model,
        runs: pair.scenarios * added,
        ...perRunOf(measured, pair.agentModelId),
      })),
    };
  }

  /** Each agent model's spend in the workspace over the last `SPEND_DAYS`. */
  async function measuredPerRun(
    context: OrganizationAccessContext,
    workspaceId: string,
  ) {
    const summary = await services.simulations.summary.summarize(
      context,
      workspaceId,
      {
        from: new Date(now().getTime() - SPEND_DAYS * DAY_MS).toISOString(),
        groupBy: 'agent_model',
      },
    );
    return new Map(
      (summary.groups ?? []).map((group) => [group.key, group.spend]),
    );
  }
}

type MeasuredSpend = SimulationRunSummaryCounts['spend'];

/** The entries whose key is among `keep`. */
function only(
  entries: readonly (readonly [string, string])[],
  keep: readonly string[],
): Record<string, string> {
  const wanted = new Set(keep);
  return Object.fromEntries(entries.filter(([key]) => wanted.has(key)));
}

/** One run's measured average for an agent model, over its priced runs. */
function perRunOf(
  measured: ReadonlyMap<string, MeasuredSpend>,
  agentModelId: string,
): { pricedRuns: number; perRunUsd: string | null } {
  const spend = measured.get(agentModelId);
  const pricedRuns = spend?.pricedRuns ?? 0;
  return {
    pricedRuns,
    // usd covers the priced runs only, so the average is over them.
    perRunUsd:
      spend === undefined || pricedRuns === 0
        ? null
        : (Number(spend.usd) / pricedRuns).toFixed(6),
  };
}

interface ScheduleSettings {
  readonly samples: number;
  readonly cadence: SimulationCadence;
}

function periodOf(cadence: SimulationCadence): 'day' | 'week' {
  return cadence === 'daily' ? 'day' : 'week';
}

/** One pair's runs each `every`: its samples, each day or each week. */
function runsEach(settings: ScheduleSettings, every: 'day' | 'week'): number {
  const perPeriod = settings.samples;
  if (periodOf(settings.cadence) === every) return perPeriod;
  // Only a daily cadence is read by the week: seven of its days.
  return perPeriod * 7;
}
