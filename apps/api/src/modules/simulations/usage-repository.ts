import { sql, type DatabaseExecutor } from '@agentrail/db';

import type { CallTokens } from '../model-spend/index.js';

/**
 * Kysely queries over `simulation_execution_usage`: what each attempt spent,
 * one row per model.
 */

/** Resolve the scope of the same stamped execution used by addCallUsage. */
export function findUsageExecution(
  executor: DatabaseExecutor,
  executionId: string,
) {
  return executor
    .selectFrom('simulation_executions')
    .select(['org_id', 'workspace_id', 'run_id'])
    .where('id', '=', executionId)
    .executeTakeFirst();
}

/**
 * Adds one provider call to its attempt's row for its model, in one
 * statement: the row is made by the attempt's first call to that model and
 * added to by every later one, so two calls arriving together cannot lose
 * either.
 *
 * Read by the attempt's own id, as the runner's report is: the id is
 * server-minted, and what names it here is the gateway, whose stamp proves it
 * holds the secret that signed the call's run token. Both scope predicates
 * are taken from the attempt's row rather than from the caller.
 *
 * The cost is worked out in `numeric`, exact to the last digit; a call with
 * no prices makes it null, and null stays null when more is added to it.
 *
 * Reasoning tokens are a part of the output, stored beside it and never added
 * to it. A call whose provider did not say leaves the row's count as it was,
 * so a row is null only while no call to its model has said.
 *
 * The attempt's scope, from its row; undefined when no attempt has that id.
 */
export async function addCallUsage(
  executor: DatabaseExecutor,
  call: CallTokens & {
    readonly executionId: string;
    readonly provider: string;
    readonly model: string;
    /** How many of `outputTokens` were reasoning; null when not reported. */
    readonly reasoningTokens: number | null;
    /** US dollars per million tokens, or null when the call has no price. */
    readonly prices: {
      readonly input: number;
      readonly output: number;
      readonly cacheRead: number;
      readonly cacheWrite: number;
    } | null;
    readonly now: Date;
  },
): Promise<
  | {
      readonly org_id: string;
      readonly workspace_id: string;
      readonly run_id: string;
      readonly execution_id: string;
    }
  | undefined
> {
  const cost =
    call.prices === null
      ? sql<string | null>`null::numeric`
      : sql<string>`(
          ${call.inputTokens}::numeric * ${call.prices.input}::numeric
          + ${call.outputTokens}::numeric * ${call.prices.output}::numeric
          + ${call.cacheReadTokens}::numeric * ${call.prices.cacheRead}::numeric
          + ${call.cacheWriteTokens}::numeric * ${call.prices.cacheWrite}::numeric
        ) / 1000000`;

  return executor
    .insertInto('simulation_execution_usage')
    .columns([
      'org_id',
      'workspace_id',
      'run_id',
      'execution_id',
      'provider',
      'model',
      'input_tokens',
      'output_tokens',
      'cache_read_tokens',
      'cache_write_tokens',
      'reasoning_tokens',
      'provider_calls',
      'cost',
      'created_at',
      'updated_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('simulation_executions')
        .select([
          'org_id',
          'workspace_id',
          'run_id',
          'id',
          eb.val(call.provider).as('provider'),
          eb.val(call.model).as('model'),
          eb.val(call.inputTokens).as('input_tokens'),
          eb.val(call.outputTokens).as('output_tokens'),
          eb.val(call.cacheReadTokens).as('cache_read_tokens'),
          eb.val(call.cacheWriteTokens).as('cache_write_tokens'),
          eb.val(call.reasoningTokens).as('reasoning_tokens'),
          eb.val(1).as('provider_calls'),
          cost.as('cost'),
          eb.val(call.now).as('created_at'),
          eb.val(call.now).as('updated_at'),
        ])
        .where('id', '=', call.executionId),
    )
    .onConflict((conflict) =>
      conflict
        .columns([
          'org_id',
          'workspace_id',
          'execution_id',
          'provider',
          'model',
        ])
        .doUpdateSet((eb) => ({
          input_tokens: eb(
            'simulation_execution_usage.input_tokens',
            '+',
            eb.ref('excluded.input_tokens'),
          ),
          output_tokens: eb(
            'simulation_execution_usage.output_tokens',
            '+',
            eb.ref('excluded.output_tokens'),
          ),
          cache_read_tokens: eb(
            'simulation_execution_usage.cache_read_tokens',
            '+',
            eb.ref('excluded.cache_read_tokens'),
          ),
          cache_write_tokens: eb(
            'simulation_execution_usage.cache_write_tokens',
            '+',
            eb.ref('excluded.cache_write_tokens'),
          ),
          // Null plus a count is null, so each side stands when the other has
          // none, and the row is null only when neither has.
          reasoning_tokens: eb.fn.coalesce(
            eb(
              'simulation_execution_usage.reasoning_tokens',
              '+',
              eb.ref('excluded.reasoning_tokens'),
            ),
            eb.ref('simulation_execution_usage.reasoning_tokens'),
            eb.ref('excluded.reasoning_tokens'),
          ),
          provider_calls: eb(
            'simulation_execution_usage.provider_calls',
            '+',
            eb.ref('excluded.provider_calls'),
          ),
          cost: eb(
            'simulation_execution_usage.cost',
            '+',
            eb.ref('excluded.cost'),
          ),
          updated_at: eb.ref('excluded.updated_at'),
        })),
    )
    .returning(['org_id', 'workspace_id', 'run_id', 'execution_id'])
    .executeTakeFirst();
}

/**
 * Each attempt's spend over all its models, one row per attempt that has any:
 * an attempt with no row counted nothing -- no call, or an agent whose traffic
 * is not read (Cursor). The cost is null when any model had no price: a
 * partial sum would read as the whole. One query for every attempt asked
 * about, served by the table's unique index.
 */
export async function sumUsageByExecution(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly executionIds: readonly string[];
  },
) {
  if (input.executionIds.length === 0) return [];
  return executor
    .selectFrom('simulation_execution_usage')
    .select([
      'execution_id',
      sql<string>`sum(input_tokens)::text`.as('input_tokens'),
      sql<string>`sum(output_tokens)::text`.as('output_tokens'),
      sql<string>`sum(cache_read_tokens)::text`.as('cache_read_tokens'),
      sql<string>`sum(cache_write_tokens)::text`.as('cache_write_tokens'),
      sql<string | null>`sum(reasoning_tokens)::text`.as('reasoning_tokens'),
      sql<string>`(sum(input_tokens) + sum(output_tokens) + sum(cache_read_tokens) + sum(cache_write_tokens))::text`.as(
        'total_tokens',
      ),
      sql<number>`sum(provider_calls)::int`.as('provider_calls'),
      sql<
        string | null
      >`case when bool_or(cost is null) then null else trim_scale(sum(cost))::text end`.as(
        'cost',
      ),
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('execution_id', 'in', input.executionIds)
    .groupBy('execution_id')
    .execute();
}

/** Per-model token and cost rows for a batch of executions, deterministic order. */
export async function listUsageByModelForExecutions(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly executionIds: readonly string[];
  },
) {
  if (input.executionIds.length === 0) return [];
  return executor
    .selectFrom('simulation_execution_usage')
    .select([
      'execution_id',
      'provider',
      'model',
      sql<string>`input_tokens::text`.as('input_tokens'),
      sql<string>`output_tokens::text`.as('output_tokens'),
      sql<string>`cache_read_tokens::text`.as('cache_read_tokens'),
      sql<string>`cache_write_tokens::text`.as('cache_write_tokens'),
      sql<string | null>`reasoning_tokens::text`.as('reasoning_tokens'),
      sql<string>`(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens)::text`.as(
        'total_tokens',
      ),
      'provider_calls',
      sql<
        string | null
      >`case when cost is null then null else trim_scale(cost)::text end`.as(
        'cost',
      ),
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('execution_id', 'in', input.executionIds)
    .orderBy('execution_id')
    .orderBy('provider')
    .orderBy('model')
    .execute();
}
