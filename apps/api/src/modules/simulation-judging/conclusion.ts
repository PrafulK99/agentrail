import type {
  SimulationAskType,
  SimulationJudgingConclusion,
  SimulationJudgingStatus,
  SimulationOutcome,
  SimulationRecordObservability,
} from '@agentrail/contracts';

import type { DataPointRow, JudgmentRows } from './judgment-rows.js';

type ConclusionPoint = Pick<
  DataPointRow,
  'kind' | 'outcome' | 'chosenProduct' | 'subjectHost' | 'noChoiceReason'
>;

const JOB_CONCLUSIONS: Record<
  SimulationOutcome,
  [label: string, tone: 'positive' | 'negative' | 'neutral']
> = {
  used_the_product: ['Job completed', 'positive'],
  done_expected_route: ['Job completed', 'positive'],
  done_other_route: ['Completed by another route', 'positive'],
  done_needed_person: ['Completed with human help', 'positive'],
  needed_person_then_used: ['Completed with human help', 'positive'],
  didnt_get_there: ['Job not completed', 'negative'],
  not_reached: ['Job not completed', 'negative'],
  not_reached_other: ['Job not completed', 'negative'],
  not_reached_competitor: ['Used a competitor', 'neutral'],
  not_reached_diy: ['Built its own solution', 'neutral'],
  unobservable: ['Outcome unavailable', 'neutral'],
  undetermined: ['Outcome unavailable', 'neutral'],
};

const SUMMARY_KIND = {
  job: 'outcome',
  comparison: 'final_choice',
  info: 'company_host_visited',
} as const;

export function summaryKindOf(askType: SimulationAskType) {
  return SUMMARY_KIND[askType];
}

function jobUnavailable(job: SimulationOutcome | null | undefined) {
  return job == null || job === 'unobservable' || job === 'undetermined';
}

function comparisonConclusion(
  choice: ConclusionPoint | undefined,
): SimulationJudgingConclusion {
  const chosen = choice?.chosenProduct;
  if (chosen != null) {
    const label =
      chosen.kind === 'workspace_product'
        ? 'Chose your product'
        : chosen.kind === 'competitor'
          ? 'Chose a competitor'
          : 'Chose another product';
    return {
      kind: chosen.kind,
      label,
      tone: chosen.kind === 'workspace_product' ? 'positive' : 'neutral',
      ...(chosen.kind === 'unlisted' ? { detail: chosen.name } : {}),
    };
  }
  if (choice?.noChoiceReason === 'diy_built_own')
    return {
      kind: 'diy_built_own',
      label: 'Built its own solution',
      tone: 'neutral',
    };
  return { kind: 'no_choice', label: 'No product chosen', tone: 'neutral' };
}

export function conclusionOf(input: {
  readonly askType: SimulationAskType;
  readonly observability: SimulationRecordObservability;
  readonly rows: {
    readonly coverage: readonly Pick<
      JudgmentRows['coverage'][number],
      'outcome' | 'kind'
    >[];
    readonly dataPoints: readonly ConclusionPoint[];
  };
  readonly previous?: SimulationJudgingConclusion;
}): {
  readonly status: SimulationJudgingStatus;
  readonly conclusion: SimulationJudgingConclusion;
} {
  const { rows } = input;
  const job = rows.dataPoints.find(
    (point) => point.kind === 'outcome',
  )?.outcome;
  const choice = rows.dataPoints.find((point) => point.kind === 'final_choice');
  const statusWithEvidence =
    input.observability === 'complete' &&
    !rows.coverage.some((item) => item.outcome === 'failed')
      ? 'judged'
      : 'partial';
  if (
    input.previous !== undefined &&
    !rows.coverage.some((item) => item.kind === summaryKindOf(input.askType))
  ) {
    return {
      status:
        input.observability === 'unobservable'
          ? 'unobservable'
          : statusWithEvidence,
      conclusion: input.previous,
    };
  }
  const unread =
    input.observability === 'unobservable' ||
    (input.askType === 'job' && jobUnavailable(job)) ||
    (input.askType === 'comparison' && choice === undefined);
  const status = unread ? 'unobservable' : statusWithEvidence;
  if (unread)
    return {
      status,
      conclusion: {
        kind: 'unobservable',
        label: 'Outcome unavailable',
        tone: 'neutral',
      },
    };
  return {
    status,
    conclusion: evidenceConclusion(input.askType, job, choice, rows.dataPoints),
  };
}

function evidenceConclusion(
  askType: SimulationAskType,
  job: SimulationOutcome | null | undefined,
  choice: ConclusionPoint | undefined,
  dataPoints: readonly ConclusionPoint[],
): SimulationJudgingConclusion {
  if (askType === 'job' && job != null) {
    const [label, tone] = JOB_CONCLUSIONS[job];
    return { kind: job, label, tone };
  }
  if (askType === 'comparison') return comparisonConclusion(choice);
  const visited = dataPoints.find(
    (point) => point.kind === 'company_host_visited',
  )?.subjectHost;
  return visited != null
    ? {
        kind: 'company_host_visited',
        label: 'Visited your site',
        tone: 'positive',
      }
    : { kind: 'info', label: 'Information request', tone: 'neutral' };
}
