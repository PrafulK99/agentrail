import type { QuestionModel } from '../../ports/model-client.js';
import { promptModel } from '../../ports/prompt-overrides.js';
import { z } from 'zod';

import {
  DATA_RULE,
  answerJsonSchema,
  developerMessageMessages,
} from './list-prompts.js';

/**
 * The steps question: one call per
 * top job of a top product, over the pages the jobs answer cited for it, for
 * the job's documented steps in the docs' order, and -- asked in the same
 * call -- the API key's variable, where the key is found and the steps
 * to get access.
 *
 * The kinds and step rules were chosen by comparing 11 models on 7
 * companies, in the developer-message layout, where GPT-6 Luna found 60 of
 * 67 steps. Its one weakness there is guarded in code: Luna wrote 8
 * success checks on Buildrunner from marketing text and page blurbs, so a
 * check names the output the docs show in code formatting and code keeps it
 * only when it finds both on the page (`research/documented-steps.ts`).
 * Asked of OpenAI's own API with the deployment's OPENAI_API_KEY; a
 * deployment may move it (`ports/prompt-overrides.ts`).
 */

export const STEPS_MODEL: QuestionModel = promptModel('brand_vault.steps', {
  provider: 'openai',
  id: 'gpt-6-luna',
});

const IDENTITY = `You read a company's own documentation and extract the steps it documents for one job, exactly as written.`;

const KINDS = `kind is exactly one of:
- api_call: an HTTP request to the product's API (method and URL)
- cli_command: a command typed in a terminal
- config_edit: a line or block added to a file or setting (file path and the line)
- sdk_call: a call to the product's SDK in code
- ui_action: a click, form or page in a web app or an MCP client's settings (name the button or URL)`;

const RULES = `${KINDS}

Rules:
- ${DATA_RULE}
- Use only what the documentation states. Do not add a step the docs do not give.
- "action" is copied from the docs word for word: the command, the YAML or code line, the URL, the button name. Code looks for it in the document.
- "surface" says where it happens (terminal, a file path, the product's web app URL, HTTP API, an MCP client).
- "needs_person" is true when only a person can do the step, outside a coding agent's terminal and repository: installing an app on GitHub, signing in to a dashboard, emailing support, approving access.
- "check" is the docs' own statement of how to tell the step worked: "text" copies that statement, and "expected" copies, from code formatting in the docs, the output the step prints when it worked. If the docs state no such check, or show no output in code formatting for it, "check" is null. Never invent one, and never use a description of a feature, a marketing sentence or a promise as a check.
- "source_url" is the source attribute of the <document> the item comes from.
- key_variable: the environment variable the docs say holds the API key, with the address API requests go to (api_url) when the docs give it; null when the docs name none.
- key_location: where the docs say a user finds or creates the key (a URL and the docs' words); null when they say nowhere.
- access_steps: the docs' steps to get access before the job (sign up, create a key, install an app), in order; empty when there are none.
- Every excerpt is a short passage copied exactly from that document.`;

const SCHEMA = `Answer with one JSON object and nothing else:
{"steps":[{"order":number,"kind":string,"action":string,"surface":string,"needs_person":boolean,"check":{"text":string,"expected":string}|null,"source_url":string}],
 "key_variable":{"name":string,"api_url":string|null,"source_url":string,"excerpt":string}|null,
 "key_location":{"url":string,"text":string,"source_url":string,"excerpt":string}|null,
 "access_steps":[{"order":number,"text":string,"needs_person":boolean,"source_url":string,"excerpt":string}]}`;

const EXAMPLE_SOURCE = 'https://mailer.example.com/docs/send-with-nodejs';

const EXAMPLE_INPUT = `<document source="${EXAMPLE_SOURCE}" kind="docs page">
## Prerequisites
To get the most out of this guide, you'll need to create an API key and verify your domain (https://mailer.example.com/domains). The API key must be stored in an environment variable called MAILER_API_KEY.

## Install the SDK
\`\`\`
npm install mailer
\`\`\`

## Send an email
\`\`\`
import { Mailer } from 'mailer';
const mailer = new Mailer('YOUR_MAILER_API_KEY');
const { data, error } = await mailer.emails.send({
  from: 'Acme <onboarding@mail.example.net>',
  to: ['delivered@mail.example.net'],
  subject: 'Hello World',
  html: '<strong>It works!</strong>',
});
\`\`\`
</document>`;

const EXAMPLE_ANSWER = `{"steps":[
 {"order":1,"kind":"ui_action","action":"verify your domain (https://mailer.example.com/domains)","surface":"https://mailer.example.com/domains","needs_person":true,"check":null,"source_url":"${EXAMPLE_SOURCE}"},
 {"order":2,"kind":"config_edit","action":"The API key must be stored in an environment variable called MAILER_API_KEY.","surface":"the project's environment","needs_person":false,"check":null,"source_url":"${EXAMPLE_SOURCE}"},
 {"order":3,"kind":"cli_command","action":"npm install mailer","surface":"terminal","needs_person":false,"check":null,"source_url":"${EXAMPLE_SOURCE}"},
 {"order":4,"kind":"sdk_call","action":"const { data, error } = await mailer.emails.send({","surface":"Mailer Node.js SDK","needs_person":false,"check":null,"source_url":"${EXAMPLE_SOURCE}"}],
 "key_variable":{"name":"MAILER_API_KEY","api_url":null,"source_url":"${EXAMPLE_SOURCE}","excerpt":"stored in an environment variable called MAILER_API_KEY"},
 "key_location":null,
 "access_steps":[{"order":1,"text":"create an API key","needs_person":true,"source_url":"${EXAMPLE_SOURCE}","excerpt":"you'll need to create an API key"}]}`;

const EXAMPLE_NOTE = `The example only shows the format. The docs above show no output for any step, so every check is null.`;

export const STEP_KINDS = [
  'api_call',
  'cli_command',
  'config_edit',
  'sdk_call',
  'ui_action',
] as const;

const quoted = { source_url: z.string(), excerpt: z.string() };

export const STEPS_ANSWER_SCHEMA = z.strictObject({
  steps: z.array(
    z.strictObject({
      order: z.number(),
      kind: z.enum(STEP_KINDS),
      action: z.string(),
      surface: z.string(),
      needs_person: z.boolean(),
      check: z
        .strictObject({ text: z.string(), expected: z.string() })
        .nullable(),
      source_url: z.string(),
    }),
  ),
  key_variable: z
    .strictObject({
      name: z.string(),
      api_url: z.string().nullable(),
      ...quoted,
    })
    .nullable(),
  key_location: z
    .strictObject({ url: z.string(), text: z.string(), ...quoted })
    .nullable(),
  access_steps: z.array(
    z.strictObject({
      order: z.number(),
      text: z.string(),
      needs_person: z.boolean(),
      ...quoted,
    }),
  ),
});
export type StepsAnswer = z.infer<typeof STEPS_ANSWER_SCHEMA>;

export const STEPS_OUTPUT_SCHEMA = answerJsonSchema(STEPS_ANSWER_SCHEMA);

export function stepsMessages(input: {
  readonly company: string;
  readonly product: string;
  readonly job: string;
  readonly documents: string;
}) {
  return developerMessageMessages({
    identity: IDENTITY,
    rules: RULES,
    schema: SCHEMA,
    exampleInput: EXAMPLE_INPUT,
    exampleAnswer: EXAMPLE_ANSWER,
    exampleNote: EXAMPLE_NOTE,
    documents: input.documents,
    question: `Based on the documentation above, list the ordered steps ${input.company} documents for the job "${input.job}" with its product "${input.product}", and the key variable, key location and access steps, as JSON.`,
  });
}
