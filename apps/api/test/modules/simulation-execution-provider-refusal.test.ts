import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import { afterEach, expect, it, vi } from 'vitest';

import * as executions from '../../src/modules/simulations/execution-repository.js';
import {
  createSimulationExecutionService,
  SimulationRunLostToProviderRefusalError,
} from '../../src/modules/simulations/execution-service.js';
import {
  PROVIDER_CREDIT_RAN_OUT,
  PROVIDER_RATE_LIMITED,
} from '../../src/modules/simulations/provider-refusal.js';
import { MAX_CAPACITY_REFUSAL_ATTEMPTS } from '../../src/modules/simulations/run-policy.js';
import * as runs from '../../src/modules/simulations/run-repository.js';
import { currentCorrelation } from '../../src/observability/correlation.js';
import { reportedRecord } from '../support/simulation-builders.js';

const runId = 'run-example';
const executionId = 'execution-example';
const runnerId = 'runner-example';
const orgId = 'org-example';
const workspaceId = 'workspace-example';
const endedAt = new Date('2026-11-29T12:00:00Z');

afterEach(() => vi.restoreAllMocks());

// Fails if someone omits the lost report, reports it on a requeued capacity
// attempt (including attempt 3), fails to report loss once the capacity cap
// or a credit refusal ends the run, or treats a recovered refusal as a loss.
it.each([
  {
    attempt: 3,
    reason: 'rate_limit' as const,
    capacityRefusalAttempts: 3,
    recovered: false,
    requeued: true,
    lost: false,
  },
  {
    attempt: MAX_CAPACITY_REFUSAL_ATTEMPTS,
    reason: 'rate_limit' as const,
    capacityRefusalAttempts: MAX_CAPACITY_REFUSAL_ATTEMPTS,
    recovered: false,
    requeued: false,
    lost: true,
  },
  {
    attempt: 1,
    reason: 'credit' as const,
    capacityRefusalAttempts: 0,
    recovered: false,
    requeued: false,
    lost: true,
  },
  {
    attempt: 3,
    reason: 'rate_limit' as const,
    capacityRefusalAttempts: 0,
    recovered: true,
    requeued: false,
    lost: false,
  },
])(
  'reports provider loss=$lost for $reason at attempt $attempt with recovery=$recovered',
  async ({
    attempt,
    reason,
    capacityRefusalAttempts,
    recovered,
    requeued,
    lost,
  }) => {
    // Repositories are stubbed below. The transaction only runs the callback.
    const database = {
      transaction: () => ({
        execute: <T>(
          operation: (transaction: DatabaseExecutor) => Promise<T>,
        ) => operation(database),
      }),
    } as DatabaseRuntime['db'];
    vi.spyOn(executions, 'lockExecutionById').mockResolvedValue({
      id: executionId,
      org_id: orgId,
      workspace_id: workspaceId,
      run_id: runId,
      attempt,
      runner_id: runnerId,
      lease_expires_at: endedAt,
      ended_at: null,
      ending: null,
      ending_cause: null,
      closed_by: null,
      agent_reported_version: null,
      cpus: null,
      memory_bytes: null,
      provider_refused_at: new Date('2026-11-29T11:58:00Z'),
      provider_refusal: {
        provider: 'openai',
        status: reason === 'credit' ? 400 : 429,
        reason,
      },
      provider_answered_at: recovered ? new Date('2026-11-29T11:59:00Z') : null,
      persona_failed_at: null,
      started_at: new Date('2026-11-29T11:55:00Z'),
      run_state: 'running',
      run_ending: null,
      current_execution_id: executionId,
      run_kind: 'baseline',
      gate_run: null,
      org_status: 'active',
    });
    vi.spyOn(executions, 'countSimulatedUserFiles').mockResolvedValue(0);
    vi.spyOn(executions, 'closeExecution').mockResolvedValue(1);
    vi.spyOn(executions, 'countStaleSignInAttempts').mockResolvedValue(0);
    vi.spyOn(executions, 'countCapacityRefusalAttempts').mockResolvedValue(
      capacityRefusalAttempts,
    );
    vi.spyOn(executions, 'findRunForEnding').mockResolvedValue({
      agent_name: 'codex',
      agent_image_digest: 'sha256:example',
      model: 'gpt-example',
      mcp_setting: 'found',
      key_placement: null,
      repository_url: null,
      repository_commit: null,
      prepared_image_digest: null,
      content: null,
      product_start: null,
      browser_setup: null,
      started_signed_in: false,
    });
    vi.spyOn(executions, 'findServedModels').mockResolvedValue([]);
    const endRun = vi.spyOn(runs, 'endRun').mockResolvedValue(1);
    const requeueRun = vi.spyOn(runs, 'requeueRun').mockResolvedValue(1);
    const reports: {
      error: Error;
      context: ReturnType<typeof currentCorrelation>;
    }[] = [];
    const service = createSimulationExecutionService({
      database,
      leaseSeconds: 60,
      maxAttempts: 3,
      runTokenSecret: 'fixture-secret',
      gatewayBaseUrl: 'http://gateway.example.com',
      judging: { request: () => Promise.resolve() },
      snapshots: undefined,
      testCredentialKey: Buffer.alloc(32),
      reportFailure: (error) => {
        reports.push({ error, context: currentCorrelation() });
      },
      now: () => endedAt,
      random: () => 0.5,
    });

    await expect(
      service.report({
        executionId,
        runnerId,
        ending: 'agent_failed',
        endingCause: 'agent exited 1',
        endedAt: endedAt.toISOString(),
        stages: [],
        artifacts: [],
        ...reportedRecord,
      }),
    ).resolves.toEqual({ kind: 'recorded' });

    expect(requeueRun).toHaveBeenCalledTimes(Number(requeued));
    if (requeued) {
      const requeueInput = requeueRun.mock.calls[0]?.[1];
      expect(requeueInput?.retryNotBefore).toBeInstanceOf(Date);
    } else {
      expect(endRun).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining(
          recovered
            ? { ending: 'agent_failed' }
            : {
                ending: 'interrupted',
                cause:
                  reason === 'credit'
                    ? PROVIDER_CREDIT_RAN_OUT
                    : PROVIDER_RATE_LIMITED,
              },
        ),
      );
    }
    expect(reports).toHaveLength(Number(lost));
    if (lost) {
      expect(reports[0]?.error).toBeInstanceOf(
        SimulationRunLostToProviderRefusalError,
      );
      expect(reports[0]?.error).toMatchObject({
        runId,
        executionId,
        attempt,
        reason,
      });
      expect(reports[0]?.context).toMatchObject({
        orgId,
        workspaceId,
        simulationRunId: runId,
      });
    }
  },
);
