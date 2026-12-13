import {
  readWorkflowContent,
  safeParseWorkflowContentV1,
  type BrandVaultSnapshot,
  type WorkflowContentV1,
} from '@agentrail/contracts';

import type {
  StarterChoice,
  WorkflowDraft,
} from '../../prompts/setup-generation/workflows.js';
import { evaluateWorkflow } from '../simulation-judging/workflow-evaluation.js';
import { configFile, type DocumentedStep } from './documented-step-content.js';
import {
  alternativesOf,
  findSurface,
  indexSnapshotFacts,
  overlayOf,
  readSeedBody,
  seedOperationOf,
} from './workflow-content.js';

/**
 * Checks a built workflow against its draft and the vault version it came
 * from. Reasons are
 * data: the drafting step adds them to the request and asks again, and
 * after the last retry they go to the logs with the capability key.
 */

export type ValidationOutcome =
  | {
      readonly kind: 'valid';
      readonly content: WorkflowContentV1;
    }
  | { readonly kind: 'rejected'; readonly reasons: readonly string[] };

/** Judge templates a result may use: none in this version. */
const JUDGE_TEMPLATES: ReadonlySet<string> = new Set();

export function validateWorkflow(input: {
  readonly snapshot: BrandVaultSnapshot;
  /** The starters the call was given; the draft names one by `name`. */
  readonly starters: readonly Pick<StarterChoice, 'name'>[];
  readonly draft: WorkflowDraft;
  readonly content: unknown;
}): ValidationOutcome {
  const { snapshot, draft } = input;
  const reasons: string[] = [];
  const facts = indexSnapshotFacts(snapshot);

  if (!input.starters.some(({ name }) => name === draft.starter))
    reasons.push(
      `The starter "${draft.starter}" is not in <starters>: give the "name" of one of them, exactly as written.`,
    );

  reasons.push(...referenceReasons(snapshot, draft, facts));
  reasons.push(...unsourcedStepReasons(snapshot, draft, facts));
  for (const file of draft.overlayFiles) {
    if (!isRepositoryPath(file.path))
      reasons.push(
        `The overlay file "${file.path}" must be a relative path to a file inside the repository, with no "..".`,
      );
  }

  const parsed = safeParseWorkflowContentV1(input.content);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      // A result whose every signal was left out (a docs check holding an
      // example value, on a step that leaves no signal of its own) gets the
      // reason the drafter can act on, not the schema's "too small".
      const [list, index, field] = issue.path;
      const title =
        issue.path.length === 3 &&
        list === 'results' &&
        typeof index === 'number' &&
        field === 'signals'
          ? draft.results[index]?.title
          : undefined;
      reasons.push(
        title !== undefined && issue.code === 'too_small'
          ? `The result "${title}" has no signal code can read: no state read, request, file or command.`
          : `${issue.path.length === 0 ? 'The workflow' : issue.path.join('.')}: ${issue.message}`,
      );
    }
    return { kind: 'rejected', reasons };
  }
  const content = parsed.data;

  reasons.push(...startingStateReasons(draft, content));

  content.results.forEach((result) => {
    const decidable = result.signals.some(
      (signal) =>
        signal.kind !== 'judge' || JUDGE_TEMPLATES.has(signal.templateId),
    );
    if (!decidable)
      reasons.push(
        `The result "${result.title}" has no signal code can read: no state read, request, file or command.`,
      );
  });

  if (reasons.length > 0) return { kind: 'rejected', reasons };
  return { kind: 'valid', content };
}

/**
 * A file check the starting repository already passes reads done in a run
 * that does nothing: Buildrunner's sharded job checked `jobs:` in a workflow
 * file that already had it, and the do-nothing gate read done (local,
 * 2026-11-09). Refused here, before a gate is spent on it.
 */
function startingStateReasons(
  draft: WorkflowDraft,
  content: WorkflowContentV1,
): string[] {
  // The record of a run that does nothing: no step, and the repository as
  // the run starts, so only a file check can read done.
  const evaluation = evaluateWorkflow(
    {
      runStartedAt: new Date(0),
      steps: [],
      networkRead: false,
      networkComplete: false,
      undecryptedHosts: new Set(),
      stateRead: null,
      files: overlayOf(draft),
      filesBefore: null,
      neededPerson: false,
      personActions: [],
      webFetches: [],
      pagesShown: [],
    },
    // Judging reads version 2's shape; this version 1 write reads as one.
    readWorkflowContent(content),
  );
  const reached = new Set(
    evaluation.steps.flatMap((step) => (step.reached ? [step.stepKey] : [])),
  );
  const done = new Set(
    evaluation.signals.flatMap((signal) =>
      signal.verdict === 'done' ? [signal.signalKey] : [],
    ),
  );
  const passes = (what: string, file: string) =>
    `${what} checks ${file}, which the starting repository already passes, so a run that does nothing reads done: check what the job changes in that file.`;
  return [
    ...content.steps.flatMap((step) =>
      reached.has(step.key)
        ? step.alternatives.flatMap(({ match }) =>
            match.kind === 'repo'
              ? [passes(`The step "${step.title}"`, match.file)]
              : [],
          )
        : [],
    ),
    ...content.results.flatMap((result) =>
      result.signals.flatMap((signal) =>
        signal.kind === 'repo' && done.has(signal.key)
          ? [passes(`The result "${result.title}"`, signal.file)]
          : [],
      ),
    ),
  ];
}

/**
 * Every step stands on a sourced step: an operation or a documented step the
 * vault gives. A surface's package, binary, MCP server or host only adds a way
 * in beside one. A step citing a surface alone ("use Agentrail's MCP server to
 * block an agent at the edge", any tool) was invented: 20 of the 21 Agentrail
 * workflows that never turned ready on prod were such steps (2026-11-16;
 * removing them was approved that day).
 */
function unsourcedStepReasons(
  snapshot: BrandVaultSnapshot,
  draft: WorkflowDraft,
  facts: ReturnType<typeof indexSnapshotFacts>,
): string[] {
  return draft.steps.flatMap((step) => {
    const sourced = step.facts.some((id) => {
      const fact = facts.get(id);
      return (
        fact !== undefined &&
        (fact.attribute === 'operation' ||
          fact.attribute === 'documented_step') &&
        alternativesOf(snapshot, fact).length > 0
      );
    });
    return sourced
      ? []
      : [
          `The step "${step.title}" names no operation or documented step from <vault>: a step must name one, and a surface's package, binary, MCP server or host only adds a way in beside it. Leave out a step the vault gives no operation or documented step for.`,
        ];
  });
}

/** Every fact, seed, claim and confirmed step the draft names exists. */
function referenceReasons(
  snapshot: BrandVaultSnapshot,
  draft: WorkflowDraft,
  facts: ReturnType<typeof indexSnapshotFacts>,
): string[] {
  const reasons: string[] = [];
  // Stored trimmed, and a workflow's title can't be empty.
  if (draft.title.trim() === '') reasons.push('The workflow has no title.');
  const referenced = [
    ...draft.steps.flatMap((step) => step.facts),
    ...draft.results.flatMap((result) => [
      result.confirmedBy,
      ...(result.readBack === null ? [] : [result.readBack]),
    ]),
    ...draft.seeds.map((seed) => seed.operation),
    ...draft.personFirst,
  ];
  for (const id of new Set(referenced)) {
    if (!facts.has(id))
      reasons.push(`The fact ${id} is not in this vault version.`);
  }

  // A title is what the step or result is, in words: parcelbox-sh.example's draft
  // titled its steps with their fact ids (local, 2026-11-09).
  for (const { title } of [...draft.steps, ...draft.results]) {
    if (facts.has(title.trim()))
      reasons.push(
        `The title "${title}" is a fact id: say what the step or result is, in words.`,
      );
  }

  // A result's file is one the agent can know: one the starting repository
  // holds, or one a fact the draft names says. Buildrunner's Proof job and
  // Tailspin's website job were checked by files no fact names
  // (`proof-visual-evidence-review.md`, `index.html`), which a run reaches
  // only by luck (local, 2026-11-09).
  const overlay = overlayOf(draft);
  const named = namedPaths(
    [...new Set(referenced)].map((id) => facts.get(id)?.value),
  );
  for (const result of draft.results) {
    if (result.repoFile === null) continue;
    const { file } = result.repoFile;
    if (!overlay.has(file) && !named.has(file))
      reasons.push(
        `The result "${result.title}" checks ${file}, which neither the starting repository (the overlay files) nor any fact the workflow names holds, so an agent can't know to make it: check a file the job changes, or give no file.`,
      );
    // The documented step's own check is read from the docs' change; a
    // second check of the same file is the model's copy of it, which held
    // the docs' example size literally (Buildrunner's runs-on, 2026-11-09).
    const confirmed = documentedStepOf(facts.get(result.confirmedBy));
    if (
      confirmed?.kind === 'config_edit' &&
      configFile(confirmed.surface) === file
    )
      reasons.push(
        `The result "${result.title}" checks ${file}, which its documented step ${result.confirmedBy} already checks from the docs' own change: give no file for it.`,
      );
  }

  // A fact a step names must give a way to match it: an operation on a
  // surface the vault describes, or a surface's package, binary, named MCP
  // server or host.
  // A documented step that gives none (setting a shell variable, a request
  // to another company's host) is left out: parcelbox-sh.example's draft kept its
  // `export` steps through every retry while the reason asked for an
  // operation instead (local, 2026-11-09).
  for (const id of new Set(draft.steps.flatMap((step) => step.facts))) {
    const fact = facts.get(id);
    if (fact === undefined || alternativesOf(snapshot, fact).length > 0)
      continue;
    reasons.push(
      fact.attribute === 'documented_step'
        ? `The documented step ${id} gives nothing a run's record could show: leave it out of the steps, and confirm no result by it.`
        : `The fact ${id} gives no way to recognise the step: name an operation, or a surface's package, binary, named MCP server, host or base URL.`,
    );
  }

  for (const seed of draft.seeds) {
    const fact = facts.get(seed.operation);
    if (fact === undefined) continue;
    const surface =
      fact.attribute === 'operation' && fact.link !== undefined
        ? findSurface(snapshot, fact.link)
        : undefined;
    if (surface?.kind !== 'api')
      reasons.push(`The seed ${seed.operation} is not an API operation.`);
    else if (seedOperationOf(snapshot, fact) === undefined)
      reasons.push(
        `The seed ${seed.operation} names an operation the API's description doesn't list, so it cannot be sent.`,
      );
    if (
      seed.bodyJson !== null &&
      readSeedBody(seed.bodyJson).kind === 'invalid'
    )
      reasons.push(`The seed ${seed.operation} has a body that is not JSON.`);
  }

  // Documented steps (decision F, 2026-11-08): only a person can do one
  // marked so, so it is never a step. And the starting state is
  // self-contained (2026-11-08, 3A): a run may start from any starter, so
  // a file a step reads or edits (its "surface", when that is a file path:
  // a config edit's file, the file an SDK call or a command works in) is an
  // overlay file, as it is before the step; otherwise the run starts from a
  // repository the job doesn't fit. An API call's or a page's surface is a
  // place on the web ("app.build.example.net"), never a file.
  for (const id of new Set(draft.steps.flatMap((step) => step.facts))) {
    const step = documentedStepOf(facts.get(id));
    if (step === undefined) continue;
    if (step.needs_person)
      reasons.push(
        `The documented step ${id} is one only a person can do: list it in "personFirst", not as a step.`,
      );
    const file = IN_REPOSITORY.has(step.kind)
      ? configFile(step.surface)
      : undefined;
    if (
      file !== undefined &&
      !draft.overlayFiles.some((overlay) => overlay.path === file)
    )
      reasons.push(
        `The documented step ${id} reads or edits ${file}: give it as an overlay file, as it is before the step.`,
      );
  }
  for (const id of draft.personFirst) {
    if (documentedStepOf(facts.get(id))?.needs_person !== true)
      reasons.push(
        `The fact ${id} in "personFirst" is not a documented step only a person can do.`,
      );
  }

  draft.results.forEach((result, index) => {
    if (result.confirmsStep > draft.steps.length)
      reasons.push(
        `Result ${index + 1} confirms step ${result.confirmsStep}, but there are ${draft.steps.length} steps.`,
      );
  });
  return reasons;
}

/**
 * Every whole word of the facts' text, without the quoting or punctuation
 * around it, as a path is compared: a fact naming `src/report.json` names
 * that path, never `report.json` (judging reads the exact path).
 */
export function namedPaths(values: readonly unknown[]): ReadonlySet<string> {
  const texts: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === 'string') texts.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (typeof value === 'object' && value !== null)
      Object.values(value).forEach(collect);
  };
  values.forEach(collect);
  return new Set(
    texts
      .flatMap((text) => text.split(/[\s`'"]+/))
      .map((word) => unwrapped(word).replace(/^\.\//, ''))
      .filter((word) => word !== ''),
  );
}

const PAIRS: readonly (readonly [string, string])[] = [
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
  ['<', '>'],
];

/**
 * A word without the prose around it: trailing punctuation, a bracket with
 * no partner inside the word (`(see src/a.ts)` gives `src/a.ts`), and a pair
 * around the whole word (`(src/report.json).`). A bracket a path holds
 * itself stays: Next.js's `src/app/(dashboard)/page.tsx`
 * and `src/app/[slug]/page.tsx` are whole paths.
 */
function unwrapped(word: string): string {
  let text = word.replace(/[.,:;]+$/, '');
  const count = (character: string) => text.split(character).length - 1;
  for (let changed = true; changed;) {
    changed = false;
    for (const [open, close] of PAIRS) {
      if (text.startsWith(open) && count(open) > count(close)) {
        text = text.slice(1);
        changed = true;
      }
      if (text.endsWith(close) && count(close) > count(open)) {
        text = text.slice(0, -1).replace(/[.,:;]+$/, '');
        changed = true;
      }
      // A pair around the whole word is the prose's, not the path's:
      // `(src/report.json)` names `src/report.json`.
      if (text.length > 1 && text.startsWith(open) && text.endsWith(close)) {
        text = text.slice(1, -1).replace(/[.,:;]+$/, '');
        changed = true;
      }
    }
  }
  return text;
}

/** The documented step kinds that happen in the repository or its terminal. */
const IN_REPOSITORY: ReadonlySet<DocumentedStep['kind']> = new Set([
  'config_edit',
  'cli_command',
  'sdk_call',
]);

function documentedStepOf(
  fact: ReturnType<ReturnType<typeof indexSnapshotFacts>['get']>,
): DocumentedStep | undefined {
  return fact?.attribute === 'documented_step'
    ? (fact.value as DocumentedStep)
    : undefined;
}

/**
 * Whether an overlay file's path names a file inside the repository root:
 * relative, no `..` segment, not empty and not a directory. The tar is
 * unpacked over the repository, so any other path would write outside it
 * or replace something the job didn't name.
 */
export function isRepositoryPath(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.endsWith('/')) return false;
  const segments = path.split('/');
  // A last segment of "." names the directory it sits in, not a file.
  return !segments.includes('..') && segments.at(-1) !== '.';
}
