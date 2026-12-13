import type { ModelSpendResourceType } from '@agentrail/db';

import type { AnsweredCall, ModelProvider } from './model-client.js';

/**
 * Who a model call was for, so its spend is recorded in `model_spend`: the
 * workspace, the product area and the caller's role in it, and the unit of
 * work it served when there is one. Each area names the pairs it records, so
 * a wrong pair does not compile; `spendFor` builds each one, so no caller
 * spells one out. A caller whose area records nothing asks for its client
 * with `null` instead.
 */
export type SpendAttribution = WorkspaceScope &
  (
    | {
        /** A simulation run's agent calls (customer spend) or its judging. */
        readonly feature: 'simulations';
        readonly source: 'agent' | 'judge';
        readonly resource: SpendResource<'simulation_run'>;
      }
    | {
        /** The Brand Vault research run's own model questions. */
        readonly feature: 'brand_research';
        readonly source: 'question';
        readonly resource: SpendResource<'brand_research_run'>;
      }
    | {
        /** Discovery's own model questions, asked before any run row exists. */
        readonly feature: 'brand_discovery';
        readonly source: 'question';
        readonly resource: null;
      }
    | {
        /** A discovery attempt's agent. */
        readonly feature: 'brand_discovery';
        readonly source: 'agent';
        readonly resource: SpendResource<'brand_attempt'>;
      }
    | {
        /** Workflow, ask and goal writing, which has no run row. */
        readonly feature: 'workflow_generation';
        readonly source: 'question';
        readonly resource: null;
      }
    | {
        /** An SDK setup attempt's agent, through the credential gateway. */
        readonly feature: 'sdk_setup';
        readonly source: 'agent';
        readonly resource: SpendResource<'sdk_setup_attempt'>;
      }
  );

interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** The unit of work a call served, by its kind and its row's id. */
export interface SpendResource<Type extends ModelSpendResourceType> {
  readonly type: Type;
  readonly id: string;
}

/** Each area's attribution, in one place. */
export const spendFor = {
  simulationAgent: (scope: WorkspaceScope, runId: string) =>
    ({
      ...scope,
      feature: 'simulations',
      source: 'agent',
      resource: { type: 'simulation_run', id: runId },
    }) satisfies SpendAttribution,
  judging: (scope: WorkspaceScope, runId: string) =>
    ({
      ...scope,
      feature: 'simulations',
      source: 'judge',
      resource: { type: 'simulation_run', id: runId },
    }) satisfies SpendAttribution,
  researchRun: (scope: WorkspaceScope, runId: string) =>
    ({
      ...scope,
      feature: 'brand_research',
      source: 'question',
      resource: { type: 'brand_research_run', id: runId },
    }) satisfies SpendAttribution,
  discoveryQuestion: (scope: WorkspaceScope) =>
    ({
      ...scope,
      feature: 'brand_discovery',
      source: 'question',
      resource: null,
    }) satisfies SpendAttribution,
  discoveryAttempt: (scope: WorkspaceScope, attemptId: string) =>
    ({
      ...scope,
      feature: 'brand_discovery',
      source: 'agent',
      resource: { type: 'brand_attempt', id: attemptId },
    }) satisfies SpendAttribution,
  generation: (scope: WorkspaceScope) =>
    ({
      ...scope,
      feature: 'workflow_generation',
      source: 'question',
      resource: null,
    }) satisfies SpendAttribution,
  sdkSetupAttempt: (scope: WorkspaceScope, attemptId: string) =>
    ({
      ...scope,
      feature: 'sdk_setup',
      source: 'agent',
      resource: { type: 'sdk_setup_attempt', id: attemptId },
    }) satisfies SpendAttribution,
};

/** A billed call as it is recorded: the answer's usage and its provider. */
export type RecordedCall = AnsweredCall & { readonly provider: ModelProvider };

/** Records one billed call's spend against its attribution. */
export type RecordModelCall = (
  attribution: SpendAttribution,
  call: RecordedCall,
) => Promise<void>;
