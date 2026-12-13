import type {
  BrandVaultSnapshot,
  WorkflowContentV1,
  WorkflowProductStart,
} from '@agentrail/contracts';

import {
  WORKFLOW_MODEL,
  workflowAnswerSchema,
  workflowDraftSchema,
  workflowMessages,
  type StarterChoice,
  type WorkflowDraft,
  type WorkflowRequestInput,
} from '../../prompts/setup-generation/workflows.js';
import type {
  SetupGenerationQuestion,
  SetupGenerationReply,
} from '../../ports/setup-generation.js';
import { buildWorkflowContent } from './workflow-content.js';
import { validateWorkflow } from './workflow-validator.js';

/**
 * The workflow request per capability, and what its answer becomes. A draft the
 * validator rejects is asked again with the validator's reasons, at most
 * `VALIDATOR_RETRIES` times; still rejected, the capability gets no workflow
 * this generation and the reasons go to the logs.
 */
export const VALIDATOR_RETRIES = 2;

export type WorkflowDraftOutcome =
  | {
      readonly kind: 'accepted';
      readonly draft: WorkflowDraft;
      readonly content: WorkflowContentV1;
      readonly productStart: WorkflowProductStart;
      readonly browserSetup: 'playwright_mcp' | null;
    }
  | { readonly kind: 'rejected'; readonly reasons: readonly string[] };

/** One workflow draft's question, to `WORKFLOW_MODEL`. */
export function workflowQuestion(
  input: WorkflowRequestInput,
): SetupGenerationQuestion {
  return {
    model: WORKFLOW_MODEL.id,
    ...workflowMessages(input),
    schema: workflowAnswerSchema(),
  };
}

export function readWorkflowReply(
  reply: SetupGenerationReply,
  context: {
    readonly snapshot: BrandVaultSnapshot;
    /** The starters the call was given: the draft must name one. */
    readonly starters: readonly Pick<StarterChoice, 'name'>[];
  },
): WorkflowDraftOutcome {
  const { snapshot, starters } = context;
  const parsed = readAnswer(reply);
  if (parsed.kind === 'rejected') return parsed;
  const draft = workflowDraftSchema.safeParse(parsed.json);
  if (!draft.success)
    return {
      kind: 'rejected',
      reasons: draft.error.issues.map(
        (issue) => `${issue.path.join('.') || 'The answer'}: ${issue.message}`,
      ),
    };
  const built = buildWorkflowContent(snapshot, draft.data);
  const validated = validateWorkflow({
    snapshot,
    starters,
    draft: draft.data,
    content: built.content,
  });
  if (validated.kind === 'rejected') return validated;
  return {
    kind: 'accepted',
    draft: draft.data,
    content: validated.content,
    productStart: built.productStart,
    browserSetup: built.browserSetup,
  };
}

/** A finished answer's JSON; anything else is a reason to ask again. */
export function readAnswer(
  reply: SetupGenerationReply,
):
  | { readonly kind: 'answer'; readonly json: unknown }
  | { readonly kind: 'rejected'; readonly reasons: readonly string[] } {
  if (!reply.finished || reply.text === null)
    return {
      kind: 'rejected',
      reasons: [
        `The answer stopped before it was finished (${reply.stopReason ?? 'no reason given'}).`,
      ],
    };
  try {
    return { kind: 'answer', json: JSON.parse(reply.text) as unknown };
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return { kind: 'rejected', reasons: ['The answer was not JSON.'] };
  }
}

/**
 * Asks once, then again with the validator's reasons while it still has
 * reasons, at most `VALIDATOR_RETRIES` more times. `attempt` is one model
 * question (a step of its own); the last outcome and its reasons are
 * returned, so the caller stores what passed and logs what didn't.
 */
export async function askWithRetries<Outcome>(
  attempt: (n: number, problems: readonly string[]) => Promise<Outcome>,
  reasonsOf: (outcome: Outcome) => readonly string[],
): Promise<{ outcome: Outcome; reasons: readonly string[] }> {
  let problems: readonly string[] = [];
  let outcome = await attempt(0, problems);
  problems = reasonsOf(outcome);
  for (let n = 1; n <= VALIDATOR_RETRIES && problems.length > 0; n += 1) {
    // eslint-disable-next-line no-await-in-loop -- each try needs the last one's reasons
    outcome = await attempt(n, problems);
    problems = reasonsOf(outcome);
  }
  return { outcome, reasons: problems };
}

/** How many drafting questions are in flight at once. */
export const DRAFTS_AT_ONCE = 4;

/** Runs `work` over `items`, `DRAFTS_AT_ONCE` at a time, in order. */
export async function inChunks<Item, Result>(
  items: readonly Item[],
  work: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = [];
  for (let start = 0; start < items.length; start += DRAFTS_AT_ONCE) {
    // eslint-disable-next-line no-await-in-loop -- bounded fan-out, one chunk at a time
    results.push(
      ...(await Promise.all(
        items.slice(start, start + DRAFTS_AT_ONCE).map(work),
      )),
    );
  }
  return results;
}
