/**
 * The problem key: two
 * failures are the same problem when surface, place, failure kind and the
 * product's answer match. Analytics groups where agents get stuck by it and
 * Recommendations raises one row per key, so both read it from here.
 */
import type {
  SimulationFailureKind,
  SimulationSurface,
  WorkflowStep,
  WorkflowStepMatch,
} from '@agentrail/contracts';

import { maskedAnswer, maskPath, renderUrl } from './answer-masking.js';
import type { FailureAnswer } from './answer-masking.js';

/** One judged failure, with the workflow step it was on when it had one. */
export interface KeyedFailure extends FailureAnswer {
  readonly surface: SimulationSurface | null;
  readonly failureKind: SimulationFailureKind;
  /** Judging's place as run: a URL, a command, a tool, a method and path. */
  readonly subjectPlace: string | null;
  /** The step the failure was on, from the run's workflow version; null without a step key. */
  readonly step: WorkflowStep | null;
  /** The alternative the run matched on that step (`step_reached`), if any. */
  readonly matchedAlternativeKey: string | null;
}

export interface ProblemKey {
  readonly surface: SimulationSurface | null;
  /** Null when neither the workflow nor judging gave a place. */
  readonly place: string | null;
  readonly failureKind: SimulationFailureKind;
  readonly answer: string;
}

// On these surfaces the workflow's alternative is a page, not the place the
// agent was refused, so the place is always judging's place as run.
const PLACE_AS_RUN_SURFACES: ReadonlySet<SimulationSurface> = new Set([
  'docs',
  'website',
  'web_app',
  'sign_up',
]);

export function problemKey(failure: KeyedFailure): ProblemKey {
  return {
    surface: failure.surface,
    place: problemPlace(failure),
    failureKind: failure.failureKind,
    answer: maskedAnswer(failure),
  };
}

/** One text per key, for grouping: two keys are equal when their texts are. */
export function problemKeyText(key: ProblemKey): string {
  return JSON.stringify([key.surface, key.place, key.failureKind, key.answer]);
}

/**
 * The matched alternative when it is on the failure's surface, else the
 * step's first alternative on that surface; with no step, or on a surface
 * that names pages, or no alternative on that surface, judging's place as
 * run, rendered by the same rules.
 */
function problemPlace(failure: KeyedFailure): string | null {
  const { surface, step } = failure;
  if (
    surface !== null &&
    step !== null &&
    !PLACE_AS_RUN_SURFACES.has(surface)
  ) {
    const onSurface = step.alternatives.filter(
      (alternative) => alternative.surface === surface,
    );
    const alternative =
      onSurface.find(
        (candidate) => candidate.key === failure.matchedAlternativeKey,
      ) ?? onSurface[0];
    if (alternative !== undefined) return renderMatch(alternative.match);
  }
  return failure.subjectPlace === null
    ? null
    : renderPlaceAsRun(failure.subjectPlace);
}

function renderMatch(match: WorkflowStepMatch): string {
  switch (match.kind) {
    case 'command':
      return [match.binary, ...match.args].join(' ');
    case 'mcp_call':
      return match.tool;
    case 'request':
      return `${match.method.toUpperCase()} ${maskPath(match.path)}`;
    case 'package_install':
      return `${match.registry} ${match.package}`;
    case 'browser':
      return `${match.host}${maskPath(match.path)}`;
    case 'repo':
      return match.file;
  }
}

const HTTP_METHOD = /^(?:get|post|put|patch|delete|head|options)$/i;

/**
 * The place as run, by the alternatives' rules. A request (a leading method)
 * is method and path, as a `request` alternative renders, so `POST
 * https://api.mailer.example/emails` and the alternative's `POST /emails` are one
 * place. Otherwise a URL is host and path. Any path has its id segments
 * masked and its query dropped, and the rest (a command, a tool name) is kept.
 */
function renderPlaceAsRun(place: string): string {
  const words = place.trim().split(/\s+/);
  const isRequest = HTTP_METHOD.test(words[0] ?? '');
  return words
    .map((word, index) => {
      if (index === 0 && isRequest) return word.toUpperCase();
      if (/^https?:\/\//.test(word)) {
        const url = renderUrl(word);
        return isRequest ? url.slice(url.search(/\/|$/)) || '/' : url;
      }
      if (word.startsWith('/')) return maskPath(word);
      return word;
    })
    .join(' ');
}
