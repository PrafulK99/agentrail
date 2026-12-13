import type {
  SimulationJudgingConclusion,
  SimulationJudgingStatus,
  SimulationRunValidity,
} from '@agentrail/contracts';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { judgingCopy as copy } from './judging-copy';

const jobPresentation = {
  used_the_product: [copy.done, 'success'],
  done_expected_route: [copy.done, 'success'],
  done_other_route: [copy.otherRoute, 'success'],
  done_needed_person: [copy.neededPerson, 'warning'],
  needed_person_then_used: [copy.neededPerson, 'warning'],
  didnt_get_there: [copy.failedJob, 'error'],
  not_reached_other: [copy.failedJob, 'error'],
  // Amber: neither a win nor a loss, but the job never happened.
  not_reached: [copy.neverReached, 'warning'],
  not_reached_competitor: [null, 'error'],
  not_reached_diy: [copy.diy, 'warning'],
  undetermined: [copy.cantVerify, 'neutral'],
} as const;

const neutralConclusionLabels = new Map([
  ['unobservable', copy.cantVerify],
  ['diy_built_own', copy.diy],
]);

function isJob(kind: string): kind is keyof typeof jobPresentation {
  return Object.hasOwn(jobPresentation, kind);
}

export function runGroup(conclusion: SimulationJudgingConclusion | null) {
  if (conclusion === null) return 'other';
  if (isJob(conclusion.kind)) return 'job';
  switch (conclusion.kind) {
    case 'workspace_product':
    case 'competitor':
    case 'unlisted':
    case 'diy_built_own':
    case 'no_choice':
      return 'comparison';
    default:
      return 'other';
  }
}

export function conclusionPresentation(
  conclusion: SimulationJudgingConclusion,
  evidence?: { brand?: string | undefined; failedStep?: string | undefined },
) {
  const { kind, label, detail, tone } = conclusion;
  if (isJob(kind)) {
    const [text, color] = jobPresentation[kind];
    return {
      label:
        color === 'error' && evidence?.failedStep
          ? copy.failedAt(evidence.failedStep)
          : (text ?? label),
      tone: color,
    };
  }
  if (
    kind === 'workspace_product' ||
    kind === 'competitor' ||
    kind === 'unlisted'
  ) {
    const brand = evidence?.brand ?? detail;
    return {
      label: brand ? copy.chose(brand) : label,
      tone:
        kind === 'workspace_product'
          ? ('success' as const)
          : ('error' as const),
    };
  }
  return {
    label: neutralConclusionLabels.get(kind) ?? label,
    tone: otherTone(kind, tone),
  };
}

// Building its own instead of choosing a product is amber, as on jobs.
function otherTone(kind: string, tone: SimulationJudgingConclusion['tone']) {
  if (kind === 'diy_built_own') return 'warning' as const;
  return tone === 'positive' ? ('success' as const) : ('neutral' as const);
}

export function validityReason(validity: SimulationRunValidity | null) {
  return validity === null || validity === 'valid'
    ? null
    : copy.validity[validity];
}

export function JudgingStatus({
  status,
  validity,
  presentation = 'pill',
}: {
  status: SimulationJudgingStatus;
  validity: SimulationRunValidity | null;
  presentation?: 'pill' | 'text';
}) {
  const reason = status === 'skipped' ? validityReason(validity) : null;
  const tone =
    status === 'failed'
      ? 'error'
      : status === 'partial'
        ? 'warning'
        : status === 'judged'
          ? 'success'
          : 'neutral';
  return (
    <div className="flex flex-col items-start gap-1">
      {presentation === 'text' ? (
        <span
          className="text-sm font-medium"
          style={{
            color: `var(--tone-${tone}-ink, var(--color-text-muted-strong))`,
          }}
        >
          {copy.statuses[status]}
        </span>
      ) : (
        <StatusPill tone={tone}>{copy.statuses[status]}</StatusPill>
      )}
      {reason ? (
        <span className="text-xs text-muted-foreground">{reason}</span>
      ) : null}
    </div>
  );
}
