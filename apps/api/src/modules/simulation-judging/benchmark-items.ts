import { renderSession } from '../simulations/session-rendering.js';
import { parseStream } from '../simulations/run-read-service.js';
import type { BenchmarkItem, ExportedRun } from './benchmark-store.js';
import { preferenceOf, type NamedProduct } from './names.js';
import {
  claimedOutcomeQuestion,
  finalChoiceQuestion,
  reasonAgainstCandidates,
  type PlannedQuestion,
} from './questions.js';
import { recordFromParts } from './record-steps.js';

/**
 * The benchmark's items for one exported run: the questions judging would
 * ask it, built by judging's own planners, so an item is a question
 * production would ask, in the wording and slice it asks with. Pure.
 *
 * - `final_choice` for a run with a final message;
 * - `reason_against` for each of the workspace's products the final answer
 *   names, once the labellers agreed the final choice is another option
 *   (`labelledChoice`), as judging asks it only after the final choice;
 * - `claimed_outcome` for a run whose code-decided outcome is not done.
 */
export function itemsOfRun(
  run: ExportedRun,
  parts: {
    readonly stream: string;
    readonly network: string | null;
  },
  labelledChoice: string | undefined,
): BenchmarkItem[] {
  const rows = renderSession(parseStream(parts.stream).lines, run.agent);
  const record = recordFromParts({
    agent: run.agent,
    startedAt: new Date(rows[0]?.at ?? 0),
    stream: parts.stream,
    network: parts.network,
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages: null,
    browserCommands: null,
    browserAddress: null,
    codexSessions: [],
    networkComplete: true,
  });
  const products = run.products.map((product): NamedProduct => ({
    ...product,
    ref: { kind: product.kind, key: product.key },
  }));
  const read = preferenceOf(rows, record.steps, products);
  const final = finalChoiceQuestion(read, products, run.request);
  const reasonAgainst =
    labelledChoice === undefined
      ? []
      : reasonAgainstCandidates(read, products, run.request).filter(
          (one) =>
            one.question.kind === 'reason_against' &&
            one.question.input.product !== labelledChoice,
        );
  const claimed =
    run.outcome === null
      ? null
      : claimedOutcomeQuestion(read, run.outcome, run.request);
  const questions: PlannedQuestion[] = [
    ...(final === null ? [] : [final]),
    ...reasonAgainst,
    ...(claimed === null ? [] : [claimed]),
  ];
  return questions.map((question) => ({
    runId: run.runId,
    executionId: run.executionId,
    agent: run.agent,
    workspaceProducts: run.products.flatMap((one) =>
      one.kind === 'workspace_product' && one.names[0] !== undefined
        ? [one.names[0].text]
        : [],
    ),
    question,
  }));
}
