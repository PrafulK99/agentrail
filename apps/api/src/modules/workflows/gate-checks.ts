import type { WorkflowContent } from '@agentrail/contracts';
import { NonRetriableError } from 'inngest';

import { normaliseQuote } from '../../domain/quote.js';
import { evaluateWorkflow } from '../simulation-judging/workflow-evaluation.js';

type JudgedRecord = Parameters<typeof evaluateWorkflow>[0];
type WorkflowEvaluation = ReturnType<typeof evaluateWorkflow>;
type Signal = WorkflowContent['results'][number]['signals'][number];

/**
 * The gate's checks in memory: the known-good record is altered the
 * way a broken run would look, and each copy goes to judging's
 * `evaluateWorkflow` with the version's content. A copy whose verdict doesn't
 * change shows the workflow can't tell the work from its absence. Nothing is
 * written. A check with nothing to act on, such as "revert the file" with no
 * repository signal, is not exercised and doesn't fail the gate.
 */

export type GateCheck =
  | 'cut_before_deciding'
  | 'remove_step_event'
  | 'error_response'
  | 'empty_state_read'
  | 'revert_file'
  /** The docs' expected text taken out of the output that showed it. */
  | 'output_removed'
  /** A step whose alternatives matched nothing in the known-good fails the gate. */
  | 'step_unreached';

export interface GateCheckResult {
  readonly check: GateCheck;
  /** The step or signal the copy altered; null for the cut, which alters the run. */
  readonly subject: string | null;
  readonly flipped: boolean;
}

/** The outcomes that say the job was done. */
const DONE_OUTCOMES: ReadonlySet<WorkflowEvaluation['outcome']> = new Set([
  'used_the_product',
  'needed_person_then_used',
  'done_expected_route',
  'done_other_route',
  'done_needed_person',
]);

export function runGateChecks(
  record: JudgedRecord,
  content: WorkflowContent,
): readonly GateCheckResult[] {
  const base = evaluateWorkflow(record, content);
  const evaluate = (copy: JudgedRecord) => evaluateWorkflow(copy, content);
  const signalOf = (evaluation: WorkflowEvaluation, signalKey: string) =>
    evaluation.signals.find((signal) => signal.signalKey === signalKey);
  const done = base.signals.filter((signal) => signal.verdict === 'done');
  const signalKind = new Map(
    content.results.flatMap((result) =>
      result.signals.map((signal) => [signal.key, signal] as const),
    ),
  );
  const results: GateCheckResult[] = [];

  // Every step from the earliest event that did the work on, and no state
  // read: the run stopped before the job was done. A state read decides with
  // no step of its own, so the events behind it count too: the requests and
  // commands that read done, and the steps the results confirm.
  const confirmed = new Set(content.results.map((result) => result.confirms));
  const workSeqs = [
    ...base.signals.flatMap((signal) =>
      (signal.deciding || signal.verdict === 'done') && signal.seq !== null
        ? [signal.seq]
        : [],
    ),
    ...base.steps.flatMap((step) =>
      confirmed.has(step.stepKey) && step.reached && step.seq !== null
        ? [step.seq]
        : [],
    ),
  ];
  const cutAt = workSeqs.length === 0 ? undefined : Math.min(...workSeqs);
  const cut = evaluate({
    ...record,
    steps:
      cutAt === undefined
        ? record.steps
        : record.steps.filter((step) => step.seq < cutAt),
    stateRead: record.stateRead === null ? null : [],
    files: filesBeforeWork(record),
  });
  results.push({
    check: 'cut_before_deciding',
    subject: null,
    flipped: !DONE_OUTCOMES.has(cut.outcome),
  });

  // A step the known-good never reached can't be told apart from its
  // absence: the gate fails for it.
  for (const step of base.steps)
    if (!step.reached)
      results.push({
        check: 'step_unreached',
        subject: step.stepKey,
        flipped: false,
      });

  // Each reached step's matched events removed: the step must read not
  // reached. A retried request matches again, so the copy drops each event
  // the step matches next until it matches none (G-A, 2026-11-05).
  for (const step of base.steps) {
    if (!step.reached || step.seq === null) continue;
    results.push({
      check: 'remove_step_event',
      subject: step.stepKey,
      flipped: !reachedWithoutItsEvents(
        record,
        step.stepKey,
        step.seq,
        evaluate,
      ),
    });
  }

  for (const signal of done) {
    const declared = signalKind.get(signal.signalKey);
    if (declared === undefined) continue;
    const result = signalCheck(record, declared, signal.seq, (copy) =>
      signalOf(evaluate(copy), signal.signalKey),
    );
    if (result !== undefined) results.push(result);
  }
  return results;
}

/**
 * The one check a done signal gets, by its kind: the deciding response
 * errored for a request, the answer removed for a state read, the agent's
 * change put back for a repository file. Undefined when the record gives it
 * nothing to act on.
 */
function signalCheck(
  record: JudgedRecord,
  signal: Signal,
  seq: number | null,
  signalAfter: (
    copy: JudgedRecord,
  ) => { readonly verdict: string; readonly seq: number | null } | undefined,
): GateCheckResult | undefined {
  const flippedBy = (check: GateCheck, copy: JudgedRecord) => ({
    check,
    subject: signal.key,
    flipped: signalAfter(copy)?.verdict !== 'done',
  });
  switch (signal.kind) {
    case 'request':
      if (seq === null) return undefined;
      return {
        check: 'error_response',
        subject: signal.key,
        flipped: !doneWithSuccessesErrored(record, seq, signalAfter),
      };
    case 'state_read':
      if (record.stateRead === null) return undefined;
      return flippedBy('empty_state_read', {
        ...record,
        stateRead: record.stateRead.filter((entry) => entry.key !== signal.key),
      });
    case 'repo': {
      if (record.files === null || record.filesBefore === null)
        return undefined;
      if (!record.filesBefore.has(signal.file)) return undefined;
      const before = record.filesBefore.get(signal.file);
      const files = new Map(record.files);
      if (typeof before === 'string') files.set(signal.file, before);
      else files.delete(signal.file);
      return flippedBy('revert_file', { ...record, files });
    }
    case 'output': {
      if (seq === null) return undefined;
      const expected = signal.text;
      return flippedBy('output_removed', {
        ...record,
        // From every call that printed it, not the deciding one alone: a run
        // that printed it twice still reads done from the other.
        steps: record.steps.map((step) =>
          (step.kind === 'request' || step.kind === 'command') &&
          step.output !== null
            ? { ...step, output: withoutText(step.output, expected) }
            : step,
        ),
      });
    }
    case 'command':
    case 'mcp_call':
    case 'judge':
      return undefined;
  }
}

/**
 * An output with the expected text gone, compared as judging compares it
 * (spacing, quote marks and backticks aside): every character of the output
 * that judging normalises the same way is dropped.
 */
function withoutText(output: string, text: string): string {
  const wanted = normaliseQuote(text);
  return normaliseQuote(output).split(wanted).join('');
}

/**
 * Whether a step still reads reached once the events it matches are gone:
 * the matched event is dropped, then each the step matches next, until it
 * matches none or reads reached with no event of its own. A step is reached
 * from a record step or, through its control's `leadsTo`, from a page the
 * browser showed, so both are dropped at the matched seq; a seq that comes
 * back after it was dropped is a reach this function doesn't know how to
 * take away, and fails loudly instead of looping.
 */
function reachedWithoutItsEvents(
  record: JudgedRecord,
  stepKey: string,
  firstSeq: number,
  evaluate: (copy: JudgedRecord) => WorkflowEvaluation,
): boolean {
  let copy = record;
  const dropped = new Set<number>();
  let matched: number | null = firstSeq;
  let reached = true;
  while (matched !== null) {
    if (dropped.has(matched)) throw new GateCheckLoopError(stepKey, matched);
    const removed = matched;
    dropped.add(removed);
    copy = {
      ...copy,
      steps: copy.steps.filter((each) => each.seq !== removed),
      pagesShown: copy.pagesShown.filter((page) => page.seq !== removed),
    };
    const after = evaluate(copy).steps.find((each) => each.stepKey === stepKey);
    reached = after?.reached === true;
    matched = after?.reached === true ? after.seq : null;
  }
  return reached;
}

/**
 * A step read reached again at a seq the check had already dropped: the
 * same record and content throw it every time, so it is never retried.
 */
export class GateCheckLoopError extends NonRetriableError {
  override readonly name = 'GateCheckLoopError';

  constructor(
    readonly stepKey: string,
    readonly seq: number,
  ) {
    super(
      'Checking a step without its events failed: the step read reached again at an event the check had already dropped.',
    );
  }
}

/**
 * The repository as it was before the agent: each path its diff touched put
 * back, and each it created removed, so a cut run's file checks read the work
 * as not done. Unchanged when the record holds no before-state.
 */
function filesBeforeWork(record: JudgedRecord): JudgedRecord['files'] {
  if (record.files === null || record.filesBefore === null) return record.files;
  const files = new Map(record.files);
  for (const [path, before] of record.filesBefore)
    if (before === null) files.delete(path);
    else files.set(path, before);
  return files;
}

/**
 * Whether a request signal still reads done once each success it reads done
 * from is answered 400, one after another: a run that sent the request twice
 * still reads done from the second (the user, 2026-11-05). The same event
 * still deciding, as for a signal that wants an error, ends it.
 */
function doneWithSuccessesErrored(
  record: JudgedRecord,
  firstSeq: number,
  signalAfter: (
    copy: JudgedRecord,
  ) => { readonly verdict: string; readonly seq: number | null } | undefined,
): boolean {
  let copy = record;
  let deciding: number | null = firstSeq;
  let done = true;
  while (deciding !== null) {
    const errored: number = deciding;
    copy = {
      ...copy,
      steps: copy.steps.map((step) =>
        step.seq === errored && step.kind === 'request'
          ? { ...step, status: 400 }
          : step,
      ),
    };
    const after = signalAfter(copy);
    done = after?.verdict === 'done';
    deciding = done && after?.seq !== errored ? (after?.seq ?? null) : null;
  }
  return done;
}
