/**
 * The check file, `agentrail.yml`: parsed with the repository's YAML package, checked against
 * the contract schema, and each entry resolved against the workspace's
 * workflows, scenarios and pairs. Pure: the rows come in.
 */
import {
  prCheckFileSchema,
  type PrCheckEntries,
  type PrCheckEntryProblem,
  type PrCheckFile,
} from '@agentrail/contracts';
import { parse, YAMLParseError } from 'yaml';

export type ParsedCheckFile =
  | { readonly kind: 'valid'; readonly file: PrCheckFile }
  /** Not YAML, an alias bomb, or not the schema: neutral `invalid_check_file`. */
  | { readonly kind: 'invalid'; readonly message: string };

export function parseCheckFile(text: string): ParsedCheckFile {
  let value: unknown;
  try {
    value = parse(text);
  } catch (error: unknown) {
    // Broken syntax, and `maxAliasCount` (default 100) refusing an alias
    // bomb: "Excessive alias count indicates a resource exhaustion attack".
    if (error instanceof YAMLParseError || error instanceof ReferenceError)
      return { kind: 'invalid', message: error.message };
    throw error;
  }
  const checked = prCheckFileSchema.safeParse(value);
  if (!checked.success) {
    const [first] = checked.error.issues;
    const where = first?.path.join('.') ?? '';
    return {
      kind: 'invalid',
      message:
        first === undefined
          ? 'The file does not list any checks.'
          : `${where === '' ? 'The file' : where}: ${first.message}`,
    };
  }
  return { kind: 'valid', file: checked.data };
}

/**
 * A workflow's title as a check file names it: lower-cased, every run
 * of characters that are not letters or digits made one `-`, none at either
 * end. "Verify a sending domain" → `verify-a-sending-domain`.
 */
export function workflowSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

export interface CheckFileRows {
  readonly workflows: readonly {
    readonly id: string;
    readonly title: string;
    readonly inUse: boolean;
  }[];
  /** Oldest first. */
  readonly namedScenarios: readonly {
    readonly scenario_id: string;
    readonly workflow_id: string | null;
    readonly scenario_version_id: string;
  }[];
  /** Oldest link first. */
  readonly pairs: readonly {
    readonly scenario_id: string;
    readonly agent_model_id: string;
    readonly agent: string;
  }[];
}

/**
 * Each entry, in file order, with what it resolved to or why not: the workflow whose title's slug is the value (two: ambiguous);
 * a version in use; its oldest named scenario; the oldest of the
 * scenario's models of the entry's agent.
 */
export function resolveEntries(
  file: PrCheckFile,
  rows: CheckFileRows,
): PrCheckEntries {
  return file.checks.map((check) => {
    const unresolved = (
      problem: PrCheckEntryProblem,
      workflowId: string | null,
    ) => ({
      ...check,
      workflowId,
      scenarioVersionId: null,
      agentModelId: null,
      testId: null,
      problem,
    });
    const matches = rows.workflows.filter(
      (workflow) => workflowSlug(workflow.title) === check.workflow,
    );
    const [workflow, second] = matches;
    if (workflow === undefined) return unresolved('unknown_workflow', null);
    if (second !== undefined) return unresolved('ambiguous_workflow', null);
    if (!workflow.inUse) return unresolved('needs_attention', workflow.id);
    const scenario = rows.namedScenarios.find(
      (one) => one.workflow_id === workflow.id,
    );
    if (scenario === undefined)
      return unresolved('no_named_scenario', workflow.id);
    const pair = rows.pairs.find(
      (one) =>
        one.scenario_id === scenario.scenario_id && one.agent === check.agent,
    );
    if (pair === undefined) return unresolved('unknown_agent', workflow.id);
    return {
      ...check,
      workflowId: workflow.id,
      scenarioVersionId: scenario.scenario_version_id,
      agentModelId: pair.agent_model_id,
      testId: null,
      problem: null,
    };
  });
}
