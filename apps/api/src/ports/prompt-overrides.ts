import { ConfigurationError } from '../errors/configuration-error.js';
import type { QuestionModel } from './model-client.js';

/**
 * Which model, prompt and version a deployment asks a fixed question with.
 *
 * Core's prompt files each pin a baseline: a model every self-hosted
 * deployment can reach with its own OpenAI or Anthropic key, and, for a
 * judging question, the `VERSION` its answers are stored under. A deployment
 * that measured something else (another provider, a calibrated wording)
 * installs one `PromptOverridePort` at startup, before anything reads a
 * prompt, a model or a version. From then on every reader -- the question's
 * rendering, the model router's route, the stored results, coverage,
 * analytics, retries and backfills -- resolves the same tuple, because they
 * all read it here.
 *
 * Installing after the first read is refused: a process that had already
 * judged with the baseline and then switched would store two tuples under
 * one version.
 */

/** The fixed questions outside judging whose model a deployment may move. */
export const PROMPT_MODEL_SLOTS = [
  'brand_vault.steps',
  'brand_vault.resolve',
  'brand_vault.validate_competitor',
  'setup.workflows',
  'setup.workflow_writer',
  'setup.goal_writer',
] as const;
export type PromptModelSlot = (typeof PROMPT_MODEL_SLOTS)[number];

/** The judging questions a model answers. */
export const JUDGING_QUESTIONS = [
  'final_choice',
  'reason_against',
  'claimed_outcome',
  'job_done',
] as const;
export type JudgingQuestion = (typeof JUDGING_QUESTIONS)[number];

/** A question's text as it is sent: the answer schema is never overridden. */
export interface RenderedPrompt {
  readonly system: string;
  readonly user: string;
}

/**
 * One judging question as a deployment asks it. `version` is what its
 * answers are stored and counted under, so it must never repeat a version
 * the deployment's database already holds for another tuple.
 * `calibratedFrom` is the Core `VERSION` the override was measured against:
 * when Core's prompt moves past it, the process refuses to start, so a
 * changed Core wording is never stored under the override's old version.
 */
export interface JudgingQuestionOverride {
  readonly calibratedFrom: number;
  readonly version: number;
  readonly model: QuestionModel;
  /** The calibrated wording, from Core's rendering of the same input. */
  readonly prompt?: (rendered: RenderedPrompt) => RenderedPrompt;
}

export interface PromptOverridePort {
  readonly models?: Readonly<Partial<Record<PromptModelSlot, QuestionModel>>>;
  readonly judging?: Readonly<
    Partial<Record<JudgingQuestion, JudgingQuestionOverride>>
  >;
}

/** A judging question as this process asks it. */
export interface ResolvedJudgingQuestion {
  readonly model: QuestionModel;
  readonly version: number;
  readonly prompt?: (rendered: RenderedPrompt) => RenderedPrompt;
}

let installed: PromptOverridePort = {};
let resolved = false;

/** Called once by a deployment's entry point, before the app is built. */
export function installPromptOverrides(port: PromptOverridePort): void {
  if (resolved)
    throw new ConfigurationError(
      'Prompt overrides must be installed before any prompt, model or judging version is read',
    );
  installed = port;
}

function overrides(): PromptOverridePort {
  resolved = true;
  return installed;
}

/**
 * A fixed question's model: the deployment's override for `slot`, or the
 * prompt file's baseline. Read through getters, so a prompt file can export
 * it as a constant and every reader still sees the installed override.
 */
export function promptModel(
  slot: PromptModelSlot,
  baseline: QuestionModel,
): QuestionModel {
  const current = () => overrides().models?.[slot] ?? baseline;
  return {
    get provider() {
      return current().provider;
    },
    get id() {
      return current().id;
    },
  };
}

/** A judging question's model, version and wording, as this process asks it. */
export function judgingQuestion(
  kind: JudgingQuestion,
  baseline: { readonly model: QuestionModel; readonly version: number },
): ResolvedJudgingQuestion {
  const override = overrides().judging?.[kind];
  if (override === undefined) return baseline;
  if (override.calibratedFrom !== baseline.version)
    throw new ConfigurationError(
      `The ${kind} judging override was calibrated against version ${String(override.calibratedFrom)}, and Core's prompt is at version ${String(baseline.version)}: calibrate it again and give it a version the database does not hold`,
    );
  return override;
}
