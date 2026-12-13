import { describe, expect, it } from 'vitest';

import {
  CHOICE_KINDS,
  KIND_VERSIONS,
  pipelineKindsFor,
} from '../../src/modules/simulation-judging/catalogue.js';
import {
  listRunsOnOtherVault,
  listRunsWithOutdatedVersions,
} from '../../src/modules/simulation-judging/history-repository.js';
import {
  endPass,
  insertCoverage,
  insertPass,
} from '../../src/modules/simulation-judging/judging-repository.js';
import {
  ids,
  insertMailer,
  insertScenario,
} from '../support/analytics-builders.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  endedRunFingerprints,
  insertQueuedRun,
  insertWorkflowVersion,
  storedRecordParts,
} from '../support/simulation-builders.js';

const at = new Date('2026-11-04T10:00:00.000Z');
const later = new Date('2026-11-05T10:00:00.000Z');

describe('the runs a vault re-judge names', () => {
  // Fails if someone reads a run's oldest judged pass instead of its latest:
  // a Mailer run judged on V1 and again on V2 would be judged a third time
  // against V2, and one now on V1 would be missed.
  it('compares each run by the vault version of its latest judged pass', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const executor = runtime.db;
      const graph = await insertActiveOrganizationGraph(executor);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const { run } = await insertQueuedRun(executor, {
        ...scope,
        createdBy: graph.user.id,
      });
      const { workflowVersionId, brandVaultVersionId: v1 } =
        await insertWorkflowVersion(executor, {
          ...scope,
          content: { schemaVersion: 1 },
        });
      const v2 = (
        await executor
          .insertInto('brand_vault_versions')
          .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
      const execution = await executor
        .insertInto('simulation_executions')
        .values({
          ...{ org_id: scope.orgId, workspace_id: scope.workspaceId },
          run_id: run.id,
          attempt: 1,
          runner_id: 'runner-a/boot-1',
          lease_expires_at: at,
          ending: 'finished',
          ending_cause: 'agent exited 0',
          record_prefix: `records/${run.id}/exec/`,
          record_parts: storedRecordParts,
          closed_by: 'runner',
          started_at: at,
          ended_at: at,
          created_at: at,
          updated_at: at,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await executor
        .updateTable('simulation_runs')
        .set({
          run_kind: 'gate',
          product_key: 'payouts',
          gate_run: 'known_good',
          workflow_version_id: workflowVersionId,
          brand_vault_version_id: v1,
          state: 'ended',
          ...endedRunFingerprints,
          ending: 'finished',
          ending_cause: 'agent exited 0',
          ended_at: at,
          current_execution_id: execution.id,
        })
        .where('id', '=', run.id)
        .execute();
      const runScope = { ...scope, runId: run.id };
      const judgedOn = async (versionId: string, when: Date) => {
        const pass = await insertPass(executor, {
          ...runScope,
          executionId: execution.id,
          brandVaultVersionId: versionId,
          setupFingerprint: endedRunFingerprints.setup_fingerprint,
          agentFingerprint: endedRunFingerprints.agent_fingerprint,
          now: when,
        });
        await endPass(executor, {
          ...scope,
          passId: pass.id,
          state: 'judged',
          failureCause: null,
          recordComplete: true,
          now: when,
        });
      };
      await judgedOn(v1, at);
      await judgedOn(v2, later);

      const page = { after: null, limit: 10 };
      expect(
        await listRunsOnOtherVault(executor, { ...scope, versionId: v2, page }),
      ).toEqual([]);
      expect(
        await listRunsOnOtherVault(executor, { ...scope, versionId: v1, page }),
      ).toEqual([run.id]);
    });
  });
});

describe('the outdated-version re-judge sweep', () => {
  // Fails if the sweep requires existing coverage for a kind before it can
  // request that kind, skips a stale answer, or applies the wrong outcome rule.
  it.each([
    { label: 'a workflow gate', gate: true, hasJudgeInstructions: false },
    {
      label: 'a standalone run with instructions',
      gate: false,
      hasJudgeInstructions: true,
    },
    {
      label: 'a standalone run without instructions',
      gate: false,
      hasJudgeInstructions: false,
    },
  ])(
    'finds missing and outdated kinds for $label',
    async ({ gate, hasJudgeInstructions }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const executor = runtime.db;
        const mailer = await insertMailer(executor);
        const { graph, scope, brandVaultVersionId: vaultVersionId } = mailer;
        const workflowVersionId = gate ? mailer.workflowVersionId : null;
        const scenario = gate
          ? null
          : await insertScenario(executor, mailer, 'named', false);
        if (scenario !== null && hasJudgeInstructions) {
          await executor
            .updateTable('scenario_versions')
            .set({ judge_instructions: 'Verify an invoice email was sent.' })
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .where('id', '=', scenario.id)
            .execute();
        }
        const { run } = await insertQueuedRun(executor, {
          ...scope,
          createdBy: graph.user.id,
        });
        const execution = await executor
          .insertInto('simulation_executions')
          .values({
            ...ids(scope),
            run_id: run.id,
            attempt: 1,
            runner_id: 'runner-a/boot-1',
            lease_expires_at: at,
            ending: 'finished',
            ending_cause: 'agent exited 0',
            record_prefix: `records/${run.id}/exec/`,
            record_parts: storedRecordParts,
            closed_by: 'runner',
            started_at: at,
            ended_at: at,
            created_at: at,
            updated_at: at,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await executor
          .insertInto('simulation_execution_usage')
          .values({
            ...ids(scope),
            run_id: run.id,
            execution_id: execution.id,
            provider: 'openai',
            model: 'gpt-6.2-astra',
            input_tokens: 100,
            output_tokens: 20,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            provider_calls: 1,
          })
          .execute();
        await executor
          .updateTable('simulation_runs')
          .set({
            run_kind: gate ? 'gate' : 'scenario',
            product_key: 'mailer',
            gate_run: gate ? 'known_good' : null,
            scenario_version_id: scenario?.id ?? null,
            scenario_kind: scenario?.kind ?? null,
            workflow_version_id: workflowVersionId,
            brand_vault_version_id: vaultVersionId,
            state: 'ended',
            ...endedRunFingerprints,
            ending: 'finished',
            ending_cause: 'agent exited 0',
            ended_at: at,
            current_execution_id: execution.id,
          })
          .where('id', '=', run.id)
          .execute();
        const pass = await insertPass(executor, {
          ...scope,
          runId: run.id,
          executionId: execution.id,
          brandVaultVersionId: vaultVersionId,
          setupFingerprint: endedRunFingerprints.setup_fingerprint,
          agentFingerprint: endedRunFingerprints.agent_fingerprint,
          now: at,
        });
        await endPass(executor, {
          ...scope,
          passId: pass.id,
          state: 'judged',
          failureCause: null,
          recordComplete: true,
          now: at,
        });
        await insertCoverage(
          executor,
          { ...scope, runId: run.id, passId: pass.id, now: at },
          [
            {
              kind: 'company_host_visited',
              version: KIND_VERSIONS.company_host_visited - 1,
              outcome: 'judged',
              failureCause: null,
              failedChecks: null,
            },
          ],
        );

        // Only company_host_visited has an answer, on an earlier version.
        // Every other applicable kind should be requested because it is missing.
        const sweep = () =>
          listRunsWithOutdatedVersions(executor, {
            versions: KIND_VERSIONS,
            limit: 50,
          });
        const applicable = pipelineKindsFor({
          workflowVersionId,
          testId: null,
          hasJudgeInstructions,
        })
          .filter((kind) => !gate || !CHOICE_KINDS.includes(kind))
          .sort();
        expect(applicable).toContain('visited_docs');
        expect(await sweep()).toEqual([
          {
            ...ids(scope),
            run_id: run.id,
            latest_pass_id: pass.id,
            kinds: applicable,
          },
        ]);

        // Once every missing kind has a current answer, only the outdated one is left.
        await insertCoverage(
          executor,
          { ...scope, runId: run.id, passId: pass.id, now: at },
          applicable
            .filter((kind) => kind !== 'company_host_visited')
            .map((kind) => ({
              kind,
              version: KIND_VERSIONS[kind],
              outcome: 'judged' as const,
              failureCause: null,
              failedChecks: null,
            })),
        );
        expect(await sweep()).toEqual([
          {
            ...ids(scope),
            run_id: run.id,
            latest_pass_id: pass.id,
            kinds: ['company_host_visited'],
          },
        ]);
      });
    },
  );
});
