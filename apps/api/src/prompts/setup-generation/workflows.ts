import type { QuestionModel } from '../../ports/model-client.js';
import { promptModel } from '../../ports/prompt-overrides.js';
import type { BrandVaultSnapshot } from '@agentrail/contracts';
import { z } from 'zod';

/**
 * The workflow draft: what the model answers for one capability. The model names
 * vault facts by id and never writes a match itself: `workflow-content.ts`
 * turns each referenced fact into the document's alternatives and signals,
 * and `workflow-validator.ts` refuses a draft that cites a fact the snapshot
 * doesn't have.
 */

export const PROMPT_VERSION = 8;

/**
 * The model that drafts workflows: GPT-6 Luna, picked by a measured test
 * (2026-11-09) of ten models from five providers on 18 jobs of five
 * companies' stored vaults, three repeats, through this prompt and the
 * validator. Luna gave the most usable drafts (94%) at $0.0027 each; Opus 5,
 * the old default, gave 91% at $0.28 each and needed a retry on 55% of jobs.
 * Where the vault holds no checkable step, Luna refused 17 of 21 jobs instead
 * of inventing a check. Scenario drafting keeps `SETUP_GENERATION_MODEL`.
 * Asked of OpenAI's own API with the deployment's OPENAI_API_KEY; a
 * deployment may move it (`ports/prompt-overrides.ts`).
 */
export const WORKFLOW_MODEL: QuestionModel = promptModel('setup.workflows', {
  provider: 'openai',
  id: 'gpt-6-luna',
});

const factIdSchema = z
  .string()
  .describe(
    'The id of a fact in the snapshot, exactly as it is written there.',
  );

const repoCheckSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('exists') }),
  z.strictObject({ kind: z.literal('text_matches'), pattern: z.string() }),
  z.strictObject({
    kind: z.literal('key_equals'),
    format: z.enum(['yaml', 'json', 'toml']),
    path: z.string(),
    value: z.union([z.string(), z.number(), z.boolean()]),
  }),
]);

export const workflowDraftSchema = z.strictObject({
  title: z.string().min(1),
  steps: z
    .array(
      z.strictObject({
        title: z.string().min(1),
        // An operation fact of a capability (an API method and path, a CLI
        // command, an MCP tool, a web app's page and request), or a surface's
        // own fact for a step that is any touch of it: a package, a binary,
        // an MCP server, an API host.
        facts: z.array(factIdSchema).min(1),
      }),
    )
    .min(1),
  results: z
    .array(
      z.strictObject({
        title: z.string().min(1),
        // The step this result confirms, by its position in `steps`, from 1.
        // A number, not z.int(): Zod gives an integer safe-integer bounds,
        // which structured output refused (P1, HTTP 400); the content
        // contract refuses a result confirming a step that isn't one.
        confirmsStep: z.number(),
        // The operation whose acceptance says the result happened.
        confirmedBy: factIdSchema,
        // An operation that reads the result back; null when the vault has
        // none. Every field is required, null saying "none", so the answer
        // always names each one.
        readBack: factIdSchema.nullable(),
        // A file the job leaves in the repository, when it leaves one.
        repoFile: z
          .strictObject({ file: z.string(), check: repoCheckSchema })
          .nullable(),
      }),
    )
    .min(1),
  // Data the job needs in the account before the agent starts: an operation
  // run with the test account, with a body from the documented test values.
  seeds: z.array(
    z.strictObject({
      operation: factIdSchema,
      // JSON text, parsed by code: structured output can't carry a
      // free-form object. Every object is closed, z.json() is
      // self-referencing and z.record() renders `propertyNames`, each
      // refused by structured output (P1, HTTP 400).
      bodyJson: z
        .string()
        .describe('The request body, as JSON text.')
        .nullable(),
    }),
  ),
  // Documented steps only a person can do (`needs_person`), which happen
  // before the agent starts: never steps (decision F, 2026-11-08).
  personFirst: z.array(factIdSchema),
  // How the agent gets in and which claims the workflow exercises are not
  // drafted: the call sees no access paths or claims (the user, 2026-11-05,
  // = a); code picks the start from the surfaces the steps sit on.
  // The starter is picked by name: the model reads each starter's
  // description and the job, so the app suits the job (2026-11-08, 2A); the
  // validator refuses a name not in <starters>.
  starter: z
    .string()
    .describe('The "name" of one starter in <starters>, exactly as written.'),
  overlayFiles: z.array(
    z.strictObject({ path: z.string(), content: z.string() }),
  ),
});

export type WorkflowDraft = z.infer<typeof workflowDraftSchema>;

/**
 * The role and rules of the workflow question, said once in the developer
 * message (`workflowMessages`). The answer is constrained by structured
 * output rather than by prose. No examples yet: they come from the drafts
 * accepted in P1's first stage (the build plan, section 7).
 */
const ROLE = `You write workflows for a product's Brand Vault: the steps someone takes to do one job with the product, and how a run's record shows each step was reached and the job done. You use only what the vault holds; you never add an operation, host, command or tool from memory.`;

const RULES: readonly string[] = [
  `A workflow covers one capability: the one in <capability>. Its steps are the operations the vault lists for that capability, in the documented order when the vault has one, else in the order a developer would take them.`,
  `Name every fact by its "id", exactly as it is written in <vault>. A step lists the facts it touches: always an operation fact or a documented step from <vault>, and, beside it when the step can be reached another way, that surface's package, binary, MCP server name or API host. A surface's fact alone is never a step: leave out a step <vault> gives no operation or documented step for. Each step's and result's "title" says in words what it is, never a fact id.`,
  `Each result says which step it confirms (by its position, from 1), which operation's acceptance shows it happened ("confirmedBy"), and, when the vault has one, an operation that reads it back ("readBack"), such as listing what was created; the product's read operations are in "readBacks". Give a file ("repoFile") only for a file the job changes that the run starts with (one of your overlay files) or that a fact you name says, checked by what the job's change puts in it, never by what the file already holds; a result whose documented step already checks that file needs none.`,
  `Seeds are data the job needs in the account before the agent starts, made with an API operation fact and a body ("bodyJson", the request body as JSON text) from the capability's documented test values. Give none when the job needs nothing first.`,
  `Pick one starter from <starters> and give its "name": one whose languages and frameworks fit the product, and, among those, the one whose app (its "description") suits the job best.`,
  `The run may start from any starter, so the job must never rely on a file the starter happens to have. Give an overlay file for every file a step reads or edits, as it is before the agent starts, and no other.`,
  `When the capability has no operation but has "documented_step" facts (the steps the company's own docs give, each with its kind, the docs' exact action and where it happens), its steps are those facts, in their "order": name each by its id. A documented step with "needs_person" true is never a step: list it in "personFirst", as something a person did before the agent started. Each result's "confirmedBy" is the documented step it confirms, usually the last one the agent takes.`,
  `For a documented "config_edit" step, give an overlay file at the path its "surface" names, as that file is before the step: a complete, working file the docs' change would edit (for a GitHub Actions workflow, a job that still has the line the docs replace). The agent makes the edit; the overlay must not contain it already.`,
  `When the capability has no operation and its documented steps name none, "productOperations" lists its product's own operations: its steps are the ones of those that do its job, named by their ids, each result's "confirmedBy" the one whose acceptance shows the job happened. Use a documented step the agent can take beside them, and list one with "needs_person" true in "personFirst".`,
  `When <problems> lists what was wrong with your last answer, fix exactly those problems.`,
];

/** A starter as the workflow call reads it. */
export interface StarterChoice {
  readonly name: string;
  /** What the app is: the starter's display name, "Tally Next.js app (invoicing)". */
  readonly description: string;
  readonly frameworks: readonly string[];
  readonly languages: readonly string[];
}

export interface WorkflowRequestInput {
  readonly snapshot: BrandVaultSnapshot;
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly starters: readonly StarterChoice[];
  /** The validator's reasons for the last answer; empty on the first ask. */
  readonly problems: readonly string[];
}

type Owner = BrandVaultSnapshot['company'];
type Surface = Owner['surfaces'][number];

/**
 * What the workflow call reads: the capability with its
 * operations, the surfaces they and the product sit on, and the plans. Not
 * claims or access paths: they were 80% of
 * the prompt, and the draft no longer picks the start or the claims. Not
 * the product's other capabilities, a docs surface's pages, or an API's
 * operations the capability doesn't name: on Mailer's first fill the whole
 * product came to 1.7 million characters.
 */
function vaultSlice(
  snapshot: BrandVaultSnapshot,
  productKey: string,
  capabilityKey: string,
) {
  const product = snapshot.products.find(({ key }) => key === productKey);
  const capability = product?.capabilities.find(
    ({ key }) => key === capabilityKey,
  );
  // The product's other read operations, as a result's read-back is often
  // another capability's (Dbcloud reads a created project back through
  // list-projects).
  const readBacks = (product?.capabilities ?? [])
    .filter(({ key }) => key !== capabilityKey)
    .flatMap(({ facts }) => facts.operation ?? [])
    .filter(({ value }) => 'op' in value && /^GET\s/i.test(value.op.trim()));
  // What the job's own steps use, in full: its operations, and the
  // operations and commands its documented steps name. A read-back is
  // listed by its method and path only, and no other command is sent:
  // parcelbox-sh.example's draft requests carried all 70 GET operations' response
  // schemas and 78 commands (389k characters a call, $0.40), for jobs that
  // use two of each.
  const steps = (capability?.facts.documented_step ?? []).map(({ value }) =>
    value.action.trim(),
  );
  const named = (text: string) => steps.some((action) => action.includes(text));
  const opOf = (value: { op: string } | { request: string }) =>
    'op' in value ? value.op.trim() : value.request.trim();
  const own = new Set(
    (capability?.facts.operation ?? []).map(({ value }) => opOf(value)),
  );
  // A job whose own steps use no operation (context.dev's
  // scrape-a-url-to-markdown, whose docs give only "Get API key") is done
  // with its product's operations, sent in full: after research files each
  // operation under its own product, a short list.
  const productOperations =
    own.size === 0 &&
    !(product?.capabilities ?? []).some(({ facts }) =>
      (facts.operation ?? []).some(({ value }) => named(opOf(value))),
    )
      ? (product?.capabilities ?? [])
          .filter(({ key }) => key !== capabilityKey)
          .flatMap(({ facts }) => facts.operation ?? [])
      : [];
  for (const { value } of productOperations) own.add(opOf(value));
  const readBackOps = new Set(readBacks.map(({ value }) => opOf(value)));
  const surface = ({ facts, ...rest }: Surface) => ({
    ...rest,
    facts: {
      ...Object.fromEntries(
        Object.entries(facts).filter(
          ([attribute]) =>
            attribute !== 'key_page' &&
            attribute !== 'api_operation' &&
            attribute !== 'cli_command',
        ),
      ),
      api_operation: (facts.api_operation ?? []).flatMap((fact) => {
        const op = `${fact.value.method.toUpperCase()} ${fact.value.path}`;
        if (own.has(op) || named(op)) return [fact];
        if (readBackOps.has(op))
          return [{ ...fact, value: { ...fact.value, responses: {} } }];
        return [];
      }),
      cli_command: (facts.cli_command ?? []).filter(({ value }) =>
        named(value.command.trim()),
      ),
    },
  });
  const shared = (owner: Owner) => ({
    key: owner.key,
    facts: owner.facts,
    surfaces: owner.surfaces.map(surface),
    plans: owner.plans,
  });
  return {
    company: shared(snapshot.company),
    product:
      product === undefined
        ? undefined
        : {
            ...shared(product),
            capability,
            readBacks,
            ...(productOperations.length === 0 ? {} : { productOperations }),
          },
  };
}

const QUESTION =
  'Write the workflow for the capability in <capability>, using only the facts in <vault>.';

/** The data the call reads, each part in its own tag. */
function contextOf(input: WorkflowRequestInput): string {
  return `<vault>
${JSON.stringify(vaultSlice(input.snapshot, input.productKey, input.capabilityKey), null, 1)}
</vault>

<starters>
${JSON.stringify(input.starters)}
</starters>

<capability>${input.capabilityKey}</capability>`;
}

/** The validator's reasons for the last answer, or nothing on the first ask. */
function problemsOf(input: WorkflowRequestInput): string {
  return input.problems.length === 0
    ? ''
    : `<problems>\n${input.problems.join('\n')}\n</problems>`;
}

/**
 * The workflow question's messages, laid out as its model's prompting guide
 * says (WORKFLOW_MODEL; "Prompt engineering", read 2026-11-09,
 * https://developers.openai.com/api/docs/guides/prompt-engineering): the
 * developer message holds Identity, Instructions and Context in that order,
 * in Markdown sections, with the long data near the end inside its own tags,
 * and the user message is the question, after the validator's reasons on a
 * retry: what changes between asks stays out of the shared prefix. No
 * Examples section yet.
 */
export function workflowMessages(input: WorkflowRequestInput): {
  readonly system: string;
  readonly user: string;
} {
  return {
    system: `# Identity\n${ROLE}\n\n# Instructions\n${RULES.map((rule) => `- ${rule}`).join('\n')}\n\n# Context\n${contextOf(input)}`,
    user:
      problemsOf(input) === ''
        ? QUESTION
        : `${problemsOf(input)}\n\n${QUESTION}`,
  };
}

/**
 * The answer schema as JSON Schema, as Zod writes it: the model's adapter
 * makes it fit its provider's structured output. The validator refuses an
 * empty title whether or not the provider takes `minLength`.
 */
export function workflowAnswerSchema(): Readonly<Record<string, unknown>> {
  return z.toJSONSchema(workflowDraftSchema);
}
