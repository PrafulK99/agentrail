import type {
  SimulationFailureKind,
  SimulationSurface,
  WorkflowContent,
} from '@agentrail/contracts';

import { problemKey, problemKeyText } from '../../domain/problem-key.js';
import { InvariantViolationError } from '../../errors/index.js';

/**
 * Where agents get stuck:
 * failed steps keyed as Recommendations keys them, then grouped. PURE.
 */

/** The first five kinds are problems in the product; the rest, everything else. */
const PRODUCT_FAILURE_KINDS: ReadonlySet<SimulationFailureKind> = new Set([
  'product_api_error',
  'product_docs_problem',
  'package_install_failure',
  'version_conflict',
  'missing_credentials',
]);

/** One judged failed step of a counted run (`FAILURE_ROWS`). */
export interface FailureRow {
  readonly runId: string;
  readonly agentModelId: string;
  /** The product the run's scenario is about. */
  readonly productKey: string;
  readonly workflowVersionId: string;
  readonly seq: number;
  readonly stepKey: string | null;
  readonly surface: SimulationSurface | null;
  readonly failureKind: SimulationFailureKind;
  readonly responseStatus: number | null;
  readonly errorCode: string | null;
  readonly subjectPlace: string | null;
  readonly responseText: string | null;
  /** The alternative the run matched on the failure's step, from its `step_reached` point. */
  readonly matchedAlternativeKey: string | null;
}

export interface StuckGroup {
  /** The problem key's text: surface, place, failure kind and answer. */
  readonly key: string;
  readonly surface: SimulationSurface | null;
  readonly place: string | null;
  readonly failureKind: SimulationFailureKind;
  readonly answer: string;
  readonly productProblem: boolean;
  /** A run counts once per group. */
  readonly runs: number;
  readonly failedSteps: number;
  readonly pairs: readonly {
    readonly agentModelId: string;
    readonly runs: number;
  }[];
  /** Runs per product the run's scenario is about, so a product's own blockers rank by its runs. */
  readonly products: readonly {
    readonly productKey: string;
    readonly runs: number;
  }[];
  readonly examples: readonly {
    readonly runId: string;
    readonly seq: number;
  }[];
}

export function stuckGroups(
  rows: readonly FailureRow[],
  contents: ReadonlyMap<string, WorkflowContent>,
): StuckGroup[] {
  const groups = new Map<
    string,
    {
      readonly key: ReturnType<typeof problemKey>;
      readonly runs: Map<string, FailureRow>;
      failedSteps: number;
      readonly examples: { runId: string; seq: number }[];
    }
  >();
  for (const row of rows) {
    const content = contents.get(row.workflowVersionId);
    if (content === undefined) {
      throw new InvariantViolationError(
        `workflow version ${row.workflowVersionId} of run ${row.runId} was not read`,
      );
    }
    const key = problemKey({
      ...row,
      step: content.steps.find((step) => step.key === row.stepKey) ?? null,
    });
    const text = problemKeyText(key);
    const group = groups.get(text) ?? {
      key,
      runs: new Map<string, FailureRow>(),
      failedSteps: 0,
      examples: [],
    };
    if (!group.runs.has(row.runId))
      group.examples.push({ runId: row.runId, seq: row.seq });
    group.runs.set(row.runId, row);
    group.failedSteps += 1;
    groups.set(text, group);
  }
  return [...groups]
    .map(([text, group]) => {
      const pairs = new Map<string, number>();
      const products = new Map<string, number>();
      for (const { agentModelId, productKey } of group.runs.values()) {
        pairs.set(agentModelId, (pairs.get(agentModelId) ?? 0) + 1);
        products.set(productKey, (products.get(productKey) ?? 0) + 1);
      }
      return {
        key: text,
        ...group.key,
        productProblem: PRODUCT_FAILURE_KINDS.has(group.key.failureKind),
        runs: group.runs.size,
        failedSteps: group.failedSteps,
        pairs: [...pairs].map(([agentModelId, runs]) => ({
          agentModelId,
          runs,
        })),
        products: [...products].map(([productKey, runs]) => ({
          productKey,
          runs,
        })),
        examples: group.examples,
      };
    })
    .sort((a, b) => b.runs - a.runs || a.key.localeCompare(b.key));
}
