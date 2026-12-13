import type { WakeRunner } from './work-events.js';
import { randomBytes } from 'node:crypto';

import type { SimulationAgentModelListResponse } from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import { z } from 'zod';

import {
  auditWriter,
  type AuditAttribution,
  type BulkAuditWriter,
} from '../../audit/audit-writer.js';
import { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import {
  agentModelsInUse,
  findUnlistedAgentModels,
  findAgentDigest,
  listCatalogue,
  listSelectableAgentModels,
  moveAgentModelLinks,
  retireUnlistedAgentModels,
  upsertAgent,
  upsertAgentModels,
  lockRegistrations,
} from './catalogue-repository.js';
import {
  findBaselineOrganization,
  findBaselineWorkspace,
  insertBaselineOrganization,
  insertBaselineUser,
  insertBaselineWorkspace,
} from './baseline-repository.js';
import { DEFAULT_AGENT_MODELS } from './prompt-run-defaults.js';
import { isLaunchableProvider } from './provider-credentials.js';
import { launchRun } from './run-launch.js';

/** Registration is the operator's, run by Deploy: no person, no tenant. */
const CATALOGUE_ATTRIBUTION: AuditAttribution = {
  caller: { type: 'system', ref: 'simulation-catalogue' },
  authorityUserId: null,
  authenticationMode: 'system',
};
const AGENT_MODEL_RETIRED = 'simulation_agent_model.retired';
const AGENT_MODEL_RESOURCE = 'simulation_agent_model';
// A scenario moved off a retired model records the change to its agents.
const SCENARIO_UPDATED = 'scenario.updated';
const SCENARIO_RESOURCE = 'scenario';

/**
 * Registering an agent and the models it offers. The models registered with
 * an agent are all of them: one no longer listed is retired, and the scenarios
 * that ran on it move to that agent's default model.
 *
 * The catalogue is the one thing that has to exist before anything can be
 * launched: the API resolves an image digest from it, and nothing starts
 * without one. It is operator data rather than schema, so it arrives through a
 * command rather than a migration -- a seeded digest would be wrong the moment
 * the image was rebuilt, and immutable history is the wrong place for a value
 * that changes on every build.
 */

/**
 * `<provider>/<model>`, which is how the two are written everywhere else --
 * `anthropic/claude-opus-5`. A model name may itself contain slashes, so only
 * the first one separates.
 */
const providerModelSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,119}\/.+$/, 'expected <provider>/<model>')
  .transform((value) => {
    const separator = value.indexOf('/');
    return {
      provider: value.slice(0, separator),
      model: value.slice(separator + 1),
    };
  })
  .refine(({ model }) => model.trim() === model && model.length <= 255, {
    message: 'the model part must be trimmed and at most 255 characters',
  });

const registrationSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    displayName: z.string().trim().min(1).max(120).optional(),
    imageReference: z.string().trim().min(1).max(512),
    /**
     * A digest, never a tag. Locally this is the image id that
     * `docker image inspect --format '{{.Id}}'` prints, which Docker also
     * exposes as a repository digest, so `<reference>@<digest>` resolves
     * without a registry. Deployed it is the digest ECR returned on push.
     */
    imageDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    models: z.array(providerModelSchema).min(1).max(64),
  })
  .strict();

export { CATALOGUE_LIST_LIMIT } from './catalogue-repository.js';

type RegisteredMove = Extract<
  RegistrationResult,
  { kind: 'registered' }
>['moved'];

/** A scenario whose links to two retired models were both moved counts once. */
function uniqueBy<Row>(rows: readonly Row[], key: (row: Row) => string) {
  return [...new Map(rows.map((row) => [key(row), row])).values()];
}

/**
 * Audit facts per statement. A fact binds 13 values and PostgreSQL takes at
 * most 65,535 in one statement, so a retirement that moves thousands of
 * scenarios writes their facts this many at a time.
 */
const AUDIT_FACTS_PER_STATEMENT = 500;

function batchesOf<Item>(items: readonly Item[], size: number) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
}
export type SimulationAgentRegistration = z.input<typeof registrationSchema>;

export type RegistrationResult =
  | {
      readonly kind: 'registered';
      readonly agent: string;
      readonly image: string;
      readonly models: ReadonlyArray<{ provider: string; model: string }>;
      readonly retired: ReadonlyArray<{ provider: string; model: string }>;
      /** Where the retired models' scenarios went, if anywhere. */
      readonly moved: {
        readonly to: { provider: string; model: string };
        readonly scenarios: number;
      } | null;
    }
  /**
   * A provider nothing can hand a credential for. Refused here rather than at
   * launch, so the catalogue never offers something that cannot run.
   */
  | { readonly kind: 'unsupported_provider'; readonly provider: string }
  /**
   * The list leaves out a model scenarios still use, and not the
   * agent's default model to move them to: retiring it would leave them on a
   * model that never runs. Nothing is written.
   */
  | {
      readonly kind: 'no_replacement';
      readonly agent: string;
      readonly dropped: ReadonlyArray<{ provider: string; model: string }>;
      /** The agent's default model, when it has one. */
      readonly defaultModel: string | null;
    };

export interface SimulationCatalogueService {
  register(
    registration: SimulationAgentRegistration,
  ): Promise<RegistrationResult>;
  list(): Promise<Awaited<ReturnType<typeof listCatalogue>>>;
  /** The pairs a run can launch, for a picker. */
  listSelectable(): Promise<SimulationAgentModelListResponse>;
}

/**
 * The do-nothing agent as its image registers it. A gate's
 * do-nothing run looks its agent model up by these names, as the known-good
 * run looks up its own.
 */
export const DO_NOTHING_AGENT = { agent: 'do-nothing', model: 'none' } as const;

/**
 * The baseline tenant, made the first time an image is registered. Registrations hold one lock, so it is made once.
 */
async function baselineWorkspace(
  transaction: DatabaseExecutor,
): Promise<{ readonly orgId: string; readonly workspaceId: string }> {
  const organization = await findBaselineOrganization(transaction);
  if (organization) {
    const workspace = await findBaselineWorkspace(transaction, organization.id);
    return { orgId: organization.id, workspaceId: workspace.id };
  }
  const user = await insertBaselineUser(transaction);
  const created = await insertBaselineOrganization(transaction, user.id);
  const workspace = await insertBaselineWorkspace(transaction, {
    orgId: created.id,
    userId: user.id,
    ingestionKey: randomBytes(32).toString('base64url'),
  });
  return { orgId: created.id, workspaceId: workspace.id };
}

/** A baseline run's ask: the same for every image. */
export const BASELINE_ASK = 'Reply with the single word done.';

export function createSimulationCatalogueService(deps: {
  readonly wakeRunner?: WakeRunner | undefined;
  readonly database: DatabaseRuntime['db'];
  /** A baseline run's time budget, as every run's. */
  readonly timeBudgetSeconds: number;
  readonly audits?: BulkAuditWriter;
  readonly now?: () => Date;
}): SimulationCatalogueService {
  const now = deps.now ?? (() => new Date());
  const audits = deps.audits ?? auditWriter;

  return {
    async register(registration) {
      const input = registrationSchema.parse(registration);
      const unsupported = input.models.find(
        ({ provider }) => !isLaunchableProvider(provider),
      );
      if (unsupported) {
        return {
          kind: 'unsupported_provider',
          provider: unsupported.provider,
        };
      }

      const at = now();
      const listed = input.models.map(({ model }) => model);
      const fallback = DEFAULT_AGENT_MODELS.find(
        (pair) => pair.agent === input.name,
      );
      const outcome = await deps.database
        .transaction()
        .execute(async (transaction) => {
          // One registration at a time: two of one image launch one baseline,
          // and two first ones make one baseline tenant.
          await lockRegistrations(transaction);
          const before = await findAgentDigest(transaction, input.name);
          // A retired model's scenarios move to the agent's default, so a list
          // that retires one in use must list the default. Checked before
          // anything is written.
          const dropped = await findUnlistedAgentModels(transaction, {
            agentName: input.name,
            listed,
          });
          if (
            dropped.length > 0 &&
            !(fallback && listed.includes(fallback.model)) &&
            (await agentModelsInUse(
              transaction,
              dropped.map((row) => row.id),
            ))
          ) {
            return {
              kind: 'no_replacement' as const,
              agent: input.name,
              dropped: dropped.map(({ provider, model }) => ({
                provider,
                model,
              })),
              defaultModel: fallback?.model ?? null,
            };
          }

          const agent = await upsertAgent(transaction, {
            name: input.name,
            displayName: input.displayName ?? input.name,
            imageReference: input.imageReference,
            imageDigest: input.imageDigest,
            now: at,
          });
          const models = await upsertAgentModels(
            transaction,
            input.models.map(({ provider, model }) => ({
              agentId: agent.id,
              provider,
              model,
              displayName: model,
              now: at,
            })),
          );
          const retired = await retireUnlistedAgentModels(transaction, {
            agentId: agent.id,
            listed,
            fields: buildSoftDelete({ deletedBy: null, now: at }),
          });
          await audits.appendMany(
            transaction,
            retired.map((row) => ({
              orgId: null,
              attribution: CATALOGUE_ATTRIBUTION,
              action: AGENT_MODEL_RETIRED,
              resourceType: AGENT_MODEL_RESOURCE,
              resourceId: row.id,
              metadata: {
                agent: agent.name,
                provider: row.provider,
                model: row.model,
              },
              correlationId: null,
            })),
          );

          // What was linked to a retired model is linked to the agent's default
          // instead, when the default is a model this registration lists.
          const replacement =
            fallback && models.find((row) => row.model === fallback.model);
          let moved: RegisteredMove = null;
          if (retired.length > 0 && replacement) {
            const links = await moveAgentModelLinks(transaction, {
              from: retired.map((row) => row.id),
              to: replacement.id,
              now: at,
            });
            const scenarios = uniqueBy(links, (row) => row.scenario_id);
            const fact = (row: { org_id: string; workspace_id: string }) => ({
              orgId: row.org_id,
              attribution: CATALOGUE_ATTRIBUTION,
              metadata: {
                workspaceId: row.workspace_id,
                replacedWith: `${replacement.provider}/${replacement.model}`,
              },
              correlationId: null,
            });
            const facts = scenarios.map((row) => ({
              ...fact(row),
              action: SCENARIO_UPDATED,
              resourceType: SCENARIO_RESOURCE,
              resourceId: row.scenario_id,
            }));
            for (const batch of batchesOf(facts, AUDIT_FACTS_PER_STATEMENT)) {
              // One after another on the transaction's one connection.
              // eslint-disable-next-line no-await-in-loop
              await audits.appendMany(transaction, batch);
            }
            moved = {
              to: { provider: replacement.provider, model: replacement.model },
              scenarios: scenarios.length,
            };
          }
          // A new image gets one baseline run, on its first listed model, in
          // the internal workspace; re-registering the same digest does not.
          const launched = before?.image_digest !== input.imageDigest;
          if (launched) {
            // The schema requires one model; the upsert returned every one.
            const [first] = input.models;
            const model = models.find(
              (row) =>
                row.provider === first?.provider && row.model === first.model,
            );
            if (model === undefined) {
              throw new InvariantViolationError(
                'Registering an agent failed: its first listed model was not upserted',
              );
            }
            const baseline = await baselineWorkspace(transaction);
            await launchRun(transaction, audits, {
              ...baseline,
              agentModelId: model.id,
              runKind: 'baseline',
              mcpSetting: 'found',
              keyPlacement: null,
              ask: BASELINE_ASK,
              timeBudgetSeconds: deps.timeBudgetSeconds,
              attribution: CATALOGUE_ATTRIBUTION,
              now: at,
            });
          }

          return {
            kind: 'registered' as const,
            agent: agent.name,
            image: `${agent.image_reference}@${agent.image_digest}`,
            models: models.map(({ provider, model }) => ({ provider, model })),
            retired: retired.map(({ provider, model }) => ({
              provider,
              model,
            })),
            moved,
            launched,
          };
        });
      if (outcome.kind !== 'registered') return outcome;
      const { launched, ...registered } = outcome;
      if (launched) await deps.wakeRunner?.();
      return registered;
    },

    list: () => listCatalogue(deps.database),

    async listSelectable() {
      const rows = await listSelectableAgentModels(deps.database);
      return {
        items: rows.map((row) => ({
          id: row.id,
          agent: row.agent,
          agentDisplayName: row.agent_display_name,
          provider: row.provider,
          model: row.model,
          modelDisplayName: row.model_display_name,
          // So a picker shows what a new prompt gets without a second list.
          isDefault: DEFAULT_AGENT_MODELS.some(
            (pair) => pair.agent === row.agent && pair.model === row.model,
          ),
        })),
      };
    },
  };
}
