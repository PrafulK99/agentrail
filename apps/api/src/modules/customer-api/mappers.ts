import {
  simulationJudgingConclusionSchema,
  type CustomerExecutionAttempt,
  type CustomerExecutionDetail,
  type CustomerExecutionResult,
  type CustomerExecutionSummary,
  type CustomerExecutionUsage,
  type CustomerScenario,
  type CustomerTopic,
  type CustomerWorkflowDetail,
  type CustomerWorkflowSummary,
  type Scenario,
  type SimulationAttemptListResponse,
  type SimulationRunHeader,
  type SimulationRunResults,
  type SimulationUsage,
  type Topic,
  type WorkflowDetail,
  type WorkflowSummary,
} from '@agentrail/contracts';

import { runStatusOf } from '../simulations/run-status.js';
import type { RenderedRow } from '../simulations/session-rendering.js';
import type { CustomerRunRow } from './repository.js';

/**
 * Every Customer API response is built here, field by field, from the web
 * app's own views or rows: nothing reaches a customer
 * that a `Customer*` schema does not name, and no audit fact, storage key,
 * image digest or held-out scenario is ever among them.
 */

export function customerTopic(topic: Topic): CustomerTopic {
  return {
    id: topic.id,
    name: topic.name,
    description: topic.description,
  };
}

export function customerWorkflowSummary(
  workflow: WorkflowSummary,
  visibleScenarioCount: number,
): CustomerWorkflowSummary {
  return {
    id: workflow.id,
    title: workflow.title,
    productKey: workflow.productKey,
    surface: workflow.surface,
    paused: workflow.paused,
    ready: workflow.currentVersion !== null,
    scenarioCount: visibleScenarioCount,
    lastAttempt:
      workflow.lastAttempt === null
        ? null
        : {
            result: workflow.lastAttempt.result,
            stoppedBy: workflow.lastAttempt.stoppedBy,
          },
  };
}

/** A workflow's detail without its held-out scenarios. */
export function customerWorkflowDetail(
  workflow: WorkflowDetail,
): CustomerWorkflowDetail {
  const scenarios = workflow.scenarios.filter((scenario) => !scenario.heldOut);
  const inUse = workflow.versions.find((version) => version.inUse);
  return {
    ...customerWorkflowSummary(workflow, scenarios.length),
    goal:
      inUse?.job == null || inUse.outcome === null
        ? null
        : { job: inUse.job, outcome: inUse.outcome },
    // A workflow with no version in use yet has no steps to show.
    steps: (inUse?.content.steps ?? []).map((step) => ({
      key: step.key,
      title: step.title,
    })),
    scenarios: scenarios.map((scenario) => ({
      id: scenario.id,
      kind: scenario.kind,
      ask: scenario.ask,
      persona: scenario.persona,
      paused: scenario.paused,
    })),
  };
}

export function customerScenario(scenario: Scenario): CustomerScenario {
  return {
    id: scenario.id,
    workflowId: scenario.workflowId,
    productKey: scenario.productKey,
    topicId: scenario.topicId,
    kind: scenario.kind,
    competitorKey: scenario.competitorKey,
    ask: scenario.currentVersion.ask,
    persona: scenario.currentVersion.persona,
    judgeInstructions: scenario.currentVersion.judgeInstructions,
    surface: scenario.surface,
    starterRepository:
      scenario.workflowId !== null
        ? null
        : scenario.starterMode === 'selected' &&
            scenario.starterRepositoryId !== null
          ? scenario.starterRepositoryId
          : scenario.starterMode === 'empty'
            ? 'empty'
            : 'auto',
    browser: scenario.browser,
    paused: scenario.paused,
    agentModelIds: scenario.agentModelIds,
  };
}

export function customerUsage(usage: SimulationUsage): CustomerExecutionUsage {
  return {
    tokensIn: usage.tokensIn,
    tokensOut: usage.tokensOut,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    reasoningTokens: usage.reasoningTokens ?? null,
    totalTokens: usage.totalTokens ?? null,
    providerCalls: usage.providerCalls,
    costUsd: usage.cost,
    byModel: (usage.byModel ?? []).map((entry) => ({
      provider: entry.provider,
      model: entry.model,
      tokensIn: entry.tokensIn,
      tokensOut: entry.tokensOut,
      cacheReadTokens: entry.cacheReadTokens,
      cacheWriteTokens: entry.cacheWriteTokens,
      reasoningTokens: entry.reasoningTokens,
      totalTokens: entry.totalTokens,
      providerCalls: entry.providerCalls,
      costUsd: entry.cost,
    })),
  };
}

export function customerExecutionSummary(
  row: CustomerRunRow,
  usage: SimulationUsage,
): CustomerExecutionSummary {
  return {
    id: row.id,
    batchId: row.batch_id,
    scenarioId: row.scenario_id,
    workflowId: row.workflow_id,
    surface: row.target_surface,
    usesByok: row.uses_byok,
    prompt: row.prompt_text,
    agent: row.agent_name,
    model: row.model,
    status: runStatusOf(row),
    judgingStatus: row.judging_status,
    conclusion: simulationJudgingConclusionSchema
      .nullable()
      .parse(row.conclusion),
    usage: customerUsage(usage),
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    endedAt: row.ended_at?.toISOString() ?? null,
  };
}

function customerAttempt(
  attempt: SimulationAttemptListResponse['attempts'][number],
): CustomerExecutionAttempt {
  return {
    attempt: attempt.attempt,
    startedAt: attempt.startedAt,
    endedAt: attempt.endedAt,
    ending: attempt.ending,
    cause: attempt.cause,
    usage: customerUsage(attempt.usage),
  };
}

/** The run's detail, without its record's storage keys, image digest or evaluation. */
export function customerExecutionDetail(
  row: CustomerRunRow,
  header: SimulationRunHeader,
  attempts: SimulationAttemptListResponse,
): CustomerExecutionDetail {
  return {
    id: row.id,
    batchId: row.batch_id,
    scenarioId: row.scenario_id,
    workflowId: row.workflow_id,
    surface: row.target_surface,
    usesByok: row.uses_byok,
    status: runStatusOf(row),
    ending: row.ending,
    endingCause: row.ending_cause,
    prompt: header.promptText,
    agent: header.agent,
    model: header.model,
    currentAttempt: header.execution.attempt,
    attempts: attempts.attempts.map(customerAttempt),
    usage: customerUsage(header.usage),
    createdAt: row.created_at.toISOString(),
    startedAt: header.execution.startedAt,
    endedAt: row.ended_at?.toISOString() ?? null,
  };
}

export function customerExecutionResult(
  results: SimulationRunResults,
): CustomerExecutionResult {
  return {
    attempt: results.attempt,
    judgingStatus: results.judgingStatus,
    runValidity: results.runValidity,
    askType: results.askType,
    recordObservability: results.recordObservability,
    conclusion: results.conclusion,
    consistencyFlags: results.consistencyFlags,
    recordComplete: results.recordComplete,
    state: results.state,
    cause: results.cause,
    sections: results.sections.map((section) => ({
      kind: section.kind,
      label: section.label,
      state: section.state,
      cause: section.cause,
      items: section.items.map((item) => ({
        ...(item.faultClass === undefined
          ? {}
          : { faultClass: item.faultClass }),
        ...(item.errorCode === undefined ? {} : { errorCode: item.errorCode }),
        ...(item.requestSummary === undefined
          ? {}
          : { requestSummary: item.requestSummary }),
        ...(item.replySummary === undefined
          ? {}
          : { replySummary: item.replySummary }),
        ...(item.subjectHost === undefined
          ? {}
          : { subjectHost: item.subjectHost }),
        subject: item.subject,
        value: item.value,
        seq: item.seq,
        evidence: item.evidence,
      })),
    })),
  };
}

/** One transcript row, as the Logs tab renders it. */
export function customerLogRow(row: RenderedRow) {
  return {
    seq: row.seq,
    at: row.at,
    kind: row.kind,
    content: [...row.content],
  };
}
