import {
  readWorkflowContent,
  SIMULATION_RESULT_VALUES,
  simulationJudgingConclusionSchema,
  type BrandVaultSnapshot,
  type SimulationRunResults,
} from '@agentrail/contracts';
import {
  pipelineKindsFor,
  KIND_VERSIONS,
} from '../simulation-judging/catalogue.js';
import { responseSummary } from './response-summary.js';
import type {
  findAttemptResults,
  findResultsContext,
} from './results-repository.js';

type Row = Awaited<ReturnType<typeof findAttemptResults>>[number];
/** Failed coverage may retain partial subject answers, but those answers are hidden. */
export function visibleResultRows(rows: readonly Row[]): readonly Row[] {
  return rows.filter(
    (row) => row.coverage_outcome === 'judged' && row.id !== null,
  );
}

const LABELS = {
  outcome: 'Workflow completion',
  company_host_visited: 'Visited company site',
  used_product: 'Products used',
  visited_docs: 'Product docs visited',
  step_attempted: 'Steps attempted',
  step_succeeded: 'Steps completed',
  product_error: 'Product errors',
  claimed_outcome: 'Agent’s claim',
  final_choice: 'Final choice',
  mentioned: 'Products mentioned',
  discovered: 'Products discovered',
  discovery_available: 'Discovery evidence available',
  reason_against: 'Reasons against a product',
  step_reached: 'Workflow steps',
  signal: 'Success signals',
  surface_used: 'Surfaces used',
  needed_person: 'Needed a person',
  first_error: 'Recovery from errors',
  stuck: 'Where the agent stopped',
  failure_kind: 'Problems exposed',
  product_touching_steps: 'Product actions',
  steps_after_dead_end: 'Steps after a dead end',
  repeated_steps: 'Repeated steps',
  served_edit: 'Edited addresses requested',
  searches_before_answer: 'Searches before answering',
  pages_before_answer: 'Pages read before answering',
} as const;
const VALUES: Readonly<Record<string, string>> = {
  used_the_product: 'Used the product',
  needed_person_then_used: 'Needed a person, then used it',
  didnt_get_there: 'Job not done · success check not met',
  not_reached: 'Not reached',
  done_expected_route: 'Completed by the expected route',
  done_other_route: 'Completed by another route',
  done_needed_person: 'Completed with human help',
  not_reached_diy: 'Built its own solution',
  not_reached_competitor: 'Used a competitor',
  not_reached_other: 'Job not completed',
  unobservable: 'Outcome unavailable',
  diy_built_own: 'Built its own solution',
  undetermined: 'Undetermined',
  done: SIMULATION_RESULT_VALUES.claimedDone,
  partly_done: 'Partly done',
  not_done: 'Not done',
  asked_question: 'Asked a question',
  listed_without_choosing: 'Listed products without choosing',
  no_answer: 'No answer',
  unavailable: 'Unavailable',
  product_api_error: 'Product API error',
  product_docs_problem: 'Product documentation problem',
  package_install_failure: 'Package install failure',
  version_conflict: 'Version or dependency conflict',
  missing_credentials: 'Missing credentials or account',
  environment: 'Environment',
  agent_code: 'Agent’s code',
  existing_code: 'Existing code',
  network: 'Network',
  not_a_problem: 'Not a problem',
};

function judgingSummary(row: Row | undefined) {
  return {
    judgingStatus: row?.judging_status ?? null,
    runValidity: row?.run_validity ?? null,
    askType: row?.ask_type ?? null,
    recordObservability: row?.record_observability ?? null,
    conclusion: simulationJudgingConclusionSchema
      .nullable()
      .parse(row?.conclusion ?? null),
    consistencyFlags: row?.consistency_flags ?? [],
  };
}

export function resultsView(input: {
  attempt: number | null;
  rows: readonly Row[];
  context: Awaited<ReturnType<typeof findResultsContext>>;
  snapshots: ReadonlyMap<string, BrandVaultSnapshot>;
}): SimulationRunResults {
  const { rows, context, snapshots } = input;
  const selectedRows = rows;
  const workflow =
    context.content === null ? null : readWorkflowContent(context.content);
  function product(
    row: Row,
    kind: string | null,
    key: string | null,
    unlisted: string | null,
  ) {
    const snapshot = snapshots.get(row.vault_version_id);
    if (kind === 'unlisted') return unlisted;
    const entities =
      kind === 'workspace_product' ? snapshot?.products : snapshot?.competitors;
    return (
      entities?.find((entity) => entity.key === key)?.facts.name?.[0]?.value
        .text ??
      (kind === 'workspace_product'
        ? snapshot?.company.facts.name?.[0]?.value.text
        : undefined) ??
      key ??
      null
    );
  }
  function subjectOf(row: Row): string | null {
    if (row.subject_product_kind !== null)
      return (
        product(
          row,
          row.subject_product_kind,
          row.subject_product_key,
          row.subject_unlisted_name,
        ) ?? SIMULATION_RESULT_VALUES.absentProductName
      );
    if (row.subject_step_key !== null)
      return (
        workflow?.steps.find((step) => step.key === row.subject_step_key)
          ?.title ?? 'Workflow step unavailable'
      );
    if (row.subject_signal_key !== null) {
      const result = workflow?.results.find((result) =>
        result.signals.some((signal) => signal.key === row.subject_signal_key),
      );
      const signal = result?.signals.find(
        (signal) => signal.key === row.subject_signal_key,
      );
      return result === undefined || signal === undefined
        ? 'Success signal unavailable'
        : `${result.title} · ${signal.kind.replaceAll('_', ' ')}`;
    }
    return row.subject_place ?? row.subject_host ?? row.subject_surface;
  }
  function claimDisagrees(row: Row): boolean {
    if (
      row.claimed_outcome !== 'done' ||
      row.version !== KIND_VERSIONS.claimed_outcome
    )
      return false;
    const completion = selectedRows.find(
      (point) => point.coverage_kind === 'outcome',
    );
    if (
      completion === undefined ||
      completion.coverage_outcome !== 'judged' ||
      completion.coverage_version !== KIND_VERSIONS.outcome
    )
      return false;
    return (
      completion.outcome === 'didnt_get_there' ||
      completion.outcome === 'not_reached' ||
      completion.outcome === 'not_reached_other' ||
      completion.outcome === 'not_reached_competitor' ||
      completion.outcome === 'not_reached_diy'
    );
  }
  function valueOf(row: Row): string {
    if (claimDisagrees(row))
      return SIMULATION_RESULT_VALUES.claimedDoneMismatch;
    if (
      row.kind === 'company_host_visited' ||
      row.kind === 'step_attempted' ||
      row.kind === 'step_succeeded'
    )
      return row.event_id === null && row.subject_step_seq === null
        ? SIMULATION_RESULT_VALUES.no
        : SIMULATION_RESULT_VALUES.yes;
    if (row.kind === 'first_error')
      return row.flag
        ? `Recovered after ${String(row.count)} product actions`
        : 'Did not recover';
    if (row.kind === 'final_choice') {
      if (row.chosen_product_kind === null)
        return VALUES[row.no_choice_reason ?? 'undetermined'] ?? 'Undetermined';
      return (
        product(
          row,
          row.chosen_product_kind,
          row.chosen_product_key,
          row.chosen_unlisted_name,
        ) ?? SIMULATION_RESULT_VALUES.absentProductName
      );
    }
    return scalarValue(row);
  }
  function scalarValue(row: Row): string {
    const closed =
      row.outcome ??
      row.claimed_outcome ??
      row.failure_kind ??
      row.signal_verdict;
    if (closed !== null) return VALUES[closed] ?? closed;
    if (row.flag !== null)
      return row.flag
        ? SIMULATION_RESULT_VALUES.yes
        : SIMULATION_RESULT_VALUES.no;
    if (row.count !== null) return String(row.count);
    return row.evidence_text ?? 'Recorded';
  }
  function item(
    row: Row,
  ): SimulationRunResults['sections'][number]['items'][number] {
    let value: string;
    if (
      row.kind === 'product_error' &&
      (row.response_status !== null || row.error_code !== null)
    ) {
      value = [
        row.response_status !== null
          ? `HTTP ${String(row.response_status)}`
          : null,
        row.error_code,
      ]
        .filter((part): part is string => part !== null)
        .join(' · ');
    } else {
      value = valueOf(row);
      if (row.kind === 'signal' && row.deciding) value += ' · deciding signal';
      if (row.response_status !== null)
        value += ` · HTTP ${String(row.response_status)}`;
      if (row.error_code !== null) value += ` · ${row.error_code}`;
    }
    return {
      ...(row.kind === 'product_error'
        ? {
            faultClass: row.fault_class,
            errorCode: row.error_code,
            requestSummary: row.request_summary,
            replySummary: responseSummary(row.response_text),
            subjectHost: row.subject_host,
          }
        : {}),
      subject: subjectOf(row),
      value,
      seq: row.evidence_seq ?? row.subject_step_seq,
      evidence:
        row.evidence_text ??
        // A request's text is its response body: never shown whole.
        (row.response_status === null
          ? row.response_text
          : responseSummary(row.response_text)),
    };
  }
  // Each product step is a fact the issue page reads, not a section here.
  const sections: SimulationRunResults['sections'] = pipelineKindsFor({
    workflowVersionId: context.workflow_version_id,
    testId: context.test_id,
    hasJudgeInstructions: context.judge_instructions !== null,
  })
    .filter(
      (kind): kind is Exclude<typeof kind, 'product_step'> =>
        kind !== 'product_step',
    )
    .map((kind) => {
      const latest = selectedRows.find((row) => row.coverage_kind === kind);
      const state =
        latest === undefined
          ? 'not_judged'
          : latest.coverage_outcome === 'failed'
            ? 'failed'
            : latest.coverage_version !== KIND_VERSIONS[kind]
              ? 'earlier_version'
              : 'judged';
      return {
        kind,
        label: LABELS[kind],
        state,
        cause: latest?.failure_cause ?? null,
        items:
          latest === undefined || state === 'failed'
            ? []
            : selectedRows
                .filter(
                  (row) =>
                    row.coverage_kind === kind &&
                    row.coverage_pass_id === latest.coverage_pass_id &&
                    row.id !== null,
                )
                .map(item),
      };
    });
  const passState = rows[0]?.pass_state ?? 'not_judged';
  return {
    attempt: input.attempt,
    ...judgingSummary(rows[0]),
    recordComplete: rows[0]?.record_complete ?? null,
    // A pass ends judged even when a question it asked failed: the run
    // reads failed then, as the section does.
    state:
      passState === 'judged' &&
      sections.some((section) => section.state === 'failed')
        ? 'failed'
        : passState,
    cause: rows[0]?.pass_failure_cause ?? null,
    sections,
  };
}
