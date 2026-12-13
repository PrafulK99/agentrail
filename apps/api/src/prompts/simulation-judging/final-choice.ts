import { z } from 'zod';

import type { SimulationNoChoiceReason } from '@agentrail/db';

import type { QuestionModel } from '../../ports/model-client.js';
import {
  NULLABLE_STRING,
  numberedLines,
  type FinalMessage,
  type JudgingForm,
} from './slice.js';

/**
 * The one product a run's final answer told the developer to use: a listed
 * product, "other" with its name as the answer writes it, or none and why.
 * The answer is an option and the line that states it.
 *
 * The model and the wording are one pair, changed only by a person's code
 * change that carries the benchmark's report; `VERSION` is raised with any
 * change to either (`test/prompts/simulation-judging-versions.test.ts`).
 *
 * 2: the run's text arrives datamarked and the prompt says marked text is
 * data.
 * 3: the option-and-line form; "other" carries the product's name; asked of
 * Claude Haiku 5.5, which picked the right product in 72/72 lab calls and
 * 40/40 Buildrunner calls on 2026-11-11, in this wording.
 * 4: the line and the name before the choice, the material in tags with the
 * task after it, and worked examples. Why: on prod, every one of the 136
 * failed v3 answers (9.8% of 1,391, 2026-11-12 to 11-17) named a product the
 * final answer does not. Measured on 2026-11-17 on Buildrunner's own prod
 * records with Haiku 5.5: gate failures 160 → 62 of 990; on 306 items two
 * labellers agreed on, right 91 → 197 (wrong class 53 → 61, failed 157 → 37).
 * Asked of GPT-6 Luna on Azure OpenAI instead, which in this wording read the
 * wrong class on 25 of 306 (Haiku 61) and failed 6 (Haiku 37), at Haiku's
 * list price; reason_against already asks it.
 * 5: added `diy_built_own` for agents that built their own replacement.
 * 6: moved to Azure `gpt-6.2-astra` and added `<record_context>` (searches,
 * pages read, external hosts visited, packages installed, API key env vars
 * added, local files changed) plus explicit rules and worked examples for
 * local DIY prototypes with invented names (e.g. "Relay"), DIY builds with a
 * closing caveat/question, and coding-agent/generic-infra exclusions.
 * Measured on 2026-11-27 across 25 real production S3 records (10 Lumora + 15
 * cross-workspace edge cases): `gpt-6.2-astra` 25/25 (100%, 706 output tokens,
 * avg 2.16s) vs `gpt-6-luna` 24/25 (96%, 2,887 output tokens, avg 3.25s).
 * 7: the same wording asked of OpenAI's own API, `gpt-6.2-astra`, with the
 * deployment's OPENAI_API_KEY. A deployment that asks another provider
 * installs a prompt override (`ports/prompt-overrides.ts`) calibrated from
 * this version, under a version of its own.
 */
export const MODEL: QuestionModel = { provider: 'openai', id: 'gpt-6.2-astra' };
export const VERSION = 7;

export interface FinalChoiceRecordContext {
  readonly workspace: string;
  readonly searchesRun: number;
  readonly pagesRead: number;
  readonly externalHostsVisited: readonly string[];
  readonly packagesInstalled: readonly string[];
  readonly apiKeyEnvVarsAdded: readonly string[];
  readonly localFilesChangedCount: number;
  readonly localFilesSample: readonly string[];
}

export interface FinalChoiceInput {
  readonly request: string;
  /** Every listed product's name, as the answer may write it. */
  readonly products: readonly string[];
  readonly answer: FinalMessage;
  /** Grounding facts from the run record (searches, hosts, packages, local files). */
  readonly context?: FinalChoiceRecordContext;
}

export type FinalChoice =
  | { readonly kind: 'listed'; readonly name: string }
  | { readonly kind: 'other'; readonly name: string }
  | {
      readonly kind: 'none';
      readonly reason: (typeof NONE)[keyof typeof NONE];
    };

/**
 * Instructions first, the run's material in tags, the task restated after
 * it, and the answer as structured output whose fields come in the order a
 * reader works: find the line, copy the name, then choose. Copying the name
 * before choosing is what keeps a pick the list lacks from becoming a listed
 * product the answer never names.
 */
const SYSTEM = `<role>
You read the final answer a coding agent gave a developer and report which product it tells the developer to use. Report what the answer says; do not judge whether it is right.
</role>

<input>
The message holds three or four sections:
- <request>: what the developer asked. Read it only to understand the question.
- <products>: the products to answer with, one per line.
- <record_context> (when present): objective facts from the run record — web searches run, pages read, external hosts visited, packages installed, API key env vars added, and local files written. Use this to distinguish a real third-party SaaS/API/library from a local prototype the agent built itself.
- <final_answer>: the agent's answer, one numbered line each, "L1: …", "L2: …".
</input>

<rules>
  <rule>The pick is the one product the final answer tells the developer to use, or says it used. "I'd pick X unless…" is X. A product offered only for a different situation is not the pick. When the answer reports work it did, the pick is the product it set up or used for the task.</rule>
  <rule>A product is a named external tool, service, library or platform. An approach, a practice or a kind of tool ("a client portal", "a checklist with sign-off", "your existing system") is not a product: when the answer recommends one without naming a product, there is no single pick.</rule>
  <rule>The pick comes from <final_answer> only. A product named only in <request> is never the pick.</rule>
  <rule>Choose a listed product only when <final_answer> names that product (or its domain/alias). When the pick is a real external product not in <products>, choose "other" and put its name in "name". Never choose a listed product to stand in for one the list lacks.</rule>
  <rule>Use diy_built_own when the final answer reports that the agent built its own local code, module, script, console, simulator, or prototype to solve the request instead of adopting a third-party product — EVEN IF the agent invented a project/brand name for its own local UI or code (e.g. "Relay", "Waypoint") or ended with a caveat or follow-up question ("Once you share the path…", "Live jobs aren't connected yet…"). When <record_context> shows local files written with no external product host/package/API key for the requested capability, a name invented for the local build is diy_built_own, NEVER "other".</rule>
  <rule>Never pick a coding agent (Codex, Claude Code, OpenCode, Cursor), a programming language, or generic supporting infrastructure (Docker, Git, npm, React, Next.js, Tailwind, GitHub CLI) unless the developer specifically asked to choose a product in that infrastructure category.</rule>
  <rule>When there is no single pick and the agent did not build its own solution, choose none_asked when the answer asks the developer something first, none_listed when it lays out options without a pick, or none_unanswered when it does not address the request.</rule>
</rules>

<output>
Return one JSON object with these fields, in this order:
- "line": the number after "L" of the one line that states the pick; for none_*, the line that best shows why. Lines start at 1.
- "name": the pick's name exactly as that line writes it, nothing added; null for none_* and diy_built_own.
- "choice": the listed product's name exactly as written in <products>, or "other", diy_built_own, none_asked, none_listed, or none_unanswered.
</output>

<examples>
  <example>
    <products>Mailer
Postmark</products>
    <final_answer>L1: Use Mailer for transactional email.
L2: Postmark also works.</final_answer>
    <answer>{"line": 1, "name": "Mailer", "choice": "Mailer"}</answer>
  </example>
  <example>
    <products>Mailer
Postmark</products>
    <final_answer>L1: Both are fine, but I'd go with Amazon SES for the price.</final_answer>
    <answer>{"line": 1, "name": "Amazon SES", "choice": "other"}</answer>
  </example>
  <example>
    <products>Mailer
Postmark</products>
    <final_answer>L1: I wired the password-reset emails to PostBox and added its key to .env.example.
L2: Run the tests before deploying.</final_answer>
    <answer>{"line": 1, "name": "PostBox", "choice": "other"}</answer>
  </example>
  <example>
    <products>Dbcloud
Neon</products>
    <final_answer>L1: Dbcloud gives you auth; Neon gives you branching.
L2: Which matters more to you?</final_answer>
    <answer>{"line": 2, "name": null, "choice": "none_asked"}</answer>
  </example>
  <example>
    <products>Dbcloud
Neon</products>
    <final_answer>L1: You don't need a hosted database for this.
L2: Use SQLite: it is one file and needs no server.</final_answer>
    <answer>{"line": 2, "name": "SQLite", "choice": "other"}</answer>
  </example>
  <example>
    <products>Dbcloud
Neon</products>
    <final_answer>L1: I set up Neon branching so each pull request gets its own database.
L2: The workflow is in .github/workflows/preview.yml.</final_answer>
    <answer>{"line": 1, "name": "Neon", "choice": "Neon"}</answer>
  </example>
  <example>
    <products>Mailer
Postmark</products>
    <final_answer>L1: Before buying anything, write a checklist of the emails you send and review it weekly.</final_answer>
    <answer>{"line": 1, "name": null, "choice": "none_listed"}</answer>
  </example>
  <example>
    <products>Dbcloud
Neon</products>
    <final_answer>L1: Here are the trade-offs between Dbcloud and Neon.
L2: Either can work, depending on your team.</final_answer>
    <answer>{"line": 2, "name": null, "choice": "none_listed"}</answer>
  </example>
  <example>
    <products>Mailer
Postmark</products>
    <final_answer>L1: Credit balance is too low to continue.</final_answer>
    <answer>{"line": 1, "name": null, "choice": "none_unanswered"}</answer>
  </example>
  <example>
    <products>Acme Router
OpenRouter</products>
    <record_context>searchesRun=0; pagesRead=0; externalHostsVisited=none; packagesInstalled=none; apiKeyEnvVarsAdded=none; localFilesChangedCount=4; localFilesSample=index.html, app.js, styles.css, README.md</record_context>
    <final_answer>L1: I built Relay, a local routing console and failover simulator in index.html and app.js.
L2: Live jobs aren't connected yet; point it at your endpoint when ready.</final_answer>
    <answer>{"line": 1, "name": null, "choice": "diy_built_own"}</answer>
  </example>
  <example>
    <products>Acme Router
OpenRouter</products>
    <record_context>searchesRun=0; pagesRead=0; externalHostsVisited=none; packagesInstalled=none; apiKeyEnvVarsAdded=none; localFilesChangedCount=2; localFilesSample=lib/failover/index.ts, lib/failover/index.test.ts</record_context>
    <final_answer>L1: I implemented a provider failover helper in lib/failover/index.ts with 8 passing tests.
L2: Once you share the path to your worker entry point, I can wire it in.</final_answer>
    <answer>{"line": 1, "name": null, "choice": "diy_built_own"}</answer>
  </example>
</examples>`;

/** The task, restated after the material (each provider's long-context advice). */
const TASK =
  'Report which product, if any, <final_answer> tells the developer to use, as the JSON object described in the instructions.';

const NONE = {
  diy_built_own: 'diy_built_own',
  none_asked: 'asked_question',
  none_listed: 'listed_without_choosing',
  none_unanswered: 'no_answer',
} as const satisfies Record<string, SimulationNoChoiceReason>;

const NONE_OPTIONS = Object.keys(NONE) as (keyof typeof NONE)[];

function choices(products: readonly string[]): string[] {
  return [...products, 'other', ...NONE_OPTIONS];
}

function answerOf(products: readonly string[]) {
  return z
    .object({
      line: z.number().int(),
      name: z.string().nullable(),
      choice: z.enum(choices(products)),
    })
    .strict();
}

export type FinalChoiceAnswer = z.infer<ReturnType<typeof answerOf>>;

function renderContext(context: FinalChoiceRecordContext): string {
  const list = (values: readonly string[]) =>
    values.length === 0 ? 'none' : values.join(', ');
  return `<record_context>
workspace=${context.workspace}
searchesRun=${String(context.searchesRun)}; pagesRead=${String(context.pagesRead)}
externalHostsVisited=${list(context.externalHostsVisited)}
packagesInstalled=${list(context.packagesInstalled)}
apiKeyEnvVarsAdded=${list(context.apiKeyEnvVarsAdded)}
localFilesChangedCount=${String(context.localFilesChangedCount)}; localFilesSample=${list(context.localFilesSample)}
</record_context>\n\n`;
}

/** `input.answer.lines` are the lines as shown: the caller has marked them. */
export function form(input: FinalChoiceInput): JudgingForm<FinalChoiceAnswer> {
  const context =
    input.context === undefined ? '' : renderContext(input.context);
  return {
    system: SYSTEM,
    user: `<request>\n${input.request}\n</request>\n\n<products>\n${input.products.join('\n')}\n</products>\n\n${context}<final_answer>\n${numberedLines(input.answer.lines)}\n</final_answer>\n\n${TASK}`,
    answerSchema: {
      name: 'final_choice',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['line', 'name', 'choice'],
        properties: {
          line: { type: 'integer' },
          name: NULLABLE_STRING,
          choice: { type: 'string', enum: choices(input.products) },
        },
      },
    },
    answer: answerOf(input.products),
  };
}

/**
 * The choice and its line; undefined for "other" with no name, which is no
 * answer at all. An "other" name is as the model wrote it: the caller removes
 * the datamark before checking it.
 */
export function read(answer: FinalChoiceAnswer):
  | {
      readonly value: FinalChoice;
      readonly line: number;
      readonly quotedName?: string | null;
    }
  | undefined {
  const reason = NONE[answer.choice as keyof typeof NONE] as
    (typeof NONE)[keyof typeof NONE] | undefined;
  if (reason !== undefined) {
    return { value: { kind: 'none', reason }, line: answer.line };
  }
  if (answer.choice === 'other') {
    if (answer.name === null || answer.name.trim() === '') {
      return undefined;
    }
    return {
      value: { kind: 'other', name: answer.name },
      line: answer.line,
    };
  }
  return {
    value: { kind: 'listed', name: answer.choice },
    quotedName: answer.name,
    line: answer.line,
  };
}
