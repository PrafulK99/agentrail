import { z } from 'zod';

import {
  DATA_RULE,
  answerJsonSchema,
  withProblems,
  type ListLayout,
} from './list-prompts.js';

/**
 * The job lister:
 * one call per top line, over that line's own pages, the docs indexes and
 * the homepage, working from what the site reader said of the line. Each job
 * cites a document by id and quotes its sentence, which code then looks for
 * in that document.
 *
 * No model and no provider is named here: the composition root picks both
 * from the role's configured route and hands the layout in.
 */

const IDENTITY = `You list the jobs a person does with one product line of a company, from the company's own pages.`;

/** A job wrongly stored in production, and the company it was stored for. */
interface RealOne {
  readonly text: string;
  readonly domain: string;
}

/**
 * One "never a job" bullet. Its real ones are left out for the company they
 * came from, so a company never sees its own record as a wrong example.
 */
interface NeverBullet {
  readonly lead: string;
  readonly intro: string;
  readonly realOnes: readonly RealOne[];
  readonly tail: string;
}

const NEVER: readonly NeverBullet[] = [
  {
    lead: 'getting access to the product: signing up, signing in, authenticating, creating or rotating an API key, installing a command line tool and logging in, choosing or upgrading a plan, talking to sales to get access.',
    intro: ' Real ones that were wrongly listed: ',
    realOnes: [
      { text: 'Authenticate with a password', domain: 'bot.example.org' },
      { text: 'sign up for an account', domain: 'bot.example.org' },
      { text: 'choose a pricing plan', domain: 'bot.example.org' },
      { text: 'install the CLI and sign in', domain: 'machines.example.org' },
    ],
    tail: ' Getting access is written elsewhere.',
  },
  {
    lead: 'a marketing claim worded as an action',
    intro: ': ',
    realOnes: [
      { text: 'Ship code faster', domain: 'build.example.net' },
      { text: 'Cut GitHub Actions costs', domain: 'build.example.net' },
      { text: 'Increase deployment frequency', domain: 'build.example.net' },
    ],
    tail: '',
  },
  {
    lead: 'the subject of a blog post or guide that is about a topic, not about using this line',
    intro: ': ',
    realOnes: [
      {
        text: 'design real-time streaming architecture handling event time and late events',
        domain: 'example.org',
      },
    ],
    tail: '',
  },
  {
    lead: 'something a visitor does that is not using the line',
    intro: ': ',
    realOnes: [
      {
        text: 'apply for a quality assurance tester role',
        domain: 'example.org',
      },
      { text: 'follow new releases', domain: 'patch.example.org' },
      {
        text: 'compare deployment options for internal tools',
        domain: 'patch.example.org',
      },
    ],
    tail: '',
  },
  {
    lead: 'reading reference material',
    intro: ': ',
    realOnes: [{ text: 'handle API errors', domain: 'gigs.example.org' }],
    tail: '',
  },
];

/**
 * The "never a job" bullet for screen operations, sent only when the line has
 * a signed-in view of the product. Measured 2026-11-21 on GPT-6 Luna: on
 * Agentrail's signed-in pages it removed every screen action in both passes
 * and kept the real jobs; sent to public pages only, it cut Wingtip's main job
 * ("run long-lived agent workloads") and Example Mail's inbound-email job.
 */
const SCREEN_OPERATIONS: NeverBullet = {
  lead: "operating a screen of the signed-in product instead of getting something done there: searching, filtering, sorting or refreshing a list, changing how a list is shown, opening a random item, editing your profile or account settings, or tidying the product's own lists (tags, categories, bulk data tools)",
  intro: '. Real ones that were wrongly listed: ',
  realOnes: [
    { text: 'filter recommendations by status', domain: 'agentrail.co' },
    { text: 'refresh recommendations', domain: 'agentrail.co' },
  ],
  tail: ` Each helps a job; it is not one. A section the product names as its own feature is never a screen operation: the purpose it states is a job, and adding one item in it is a step of that job. A section "for the team's release calendar, week by week" gives "plan the release schedule", not only "add a release to a day".`,
};

function neverBullet(bullet: NeverBullet, domain: string): string {
  const shown = bullet.realOnes.filter((one) => one.domain !== domain);
  const examples =
    shown.length === 0
      ? bullet.lead.endsWith('.')
        ? ''
        : '.'
      : `${bullet.intro}${shown.map(({ text }) => `"${text}"`).join(', ')}.`;
  return `  - ${bullet.lead}${examples}${bullet.tail}`;
}

function rules(domain: string, signedIn: boolean): string {
  const never = signedIn ? [...NEVER, SCREEN_OPERATIONS] : NEVER;
  return `Rules:
- ${DATA_RULE}
- Use only the documents and what <line>, <understanding> and <surfaces> say. After you answer, a program looks for every quote in the document you name, and a job whose quote is not there is thrown away. Leave out anything the documents do not show.
- A document may be the signed-in view of the product, written by someone who explored it; treat each 'A person can …' line as a sentence of that page.
- A job is one thing a person gets done with this line, named the way that person would say it, as a short verb phrase: "send an email", "verify a sending domain". The test: someone could watch it being done and say when it is finished.
- Work from the understanding. For each situation in <situations>, ask what the person does with this line to get what they want; that is a job. Then add the other jobs the documents show for this line. An endpoint, a command, a tool or a reference page is not a job in itself: it belongs to the job it serves.
- These are never jobs:
${never.map((bullet) => neverBullet(bullet, domain)).join('\n')}
- A line that is a service the company performs for its customer, with nothing for the customer to operate (an agency's "Cloud & DevOps"): its jobs are what a visitor does to engage it, such as "see what the service covers" and "ask for a quote", once each.
- One job, not several: the same job for different languages, frameworks, operating systems, runner sizes, build tools or SDKs is one job, and so is the same speed-up applied to different things (dependencies, Docker layers, images, Git checkouts, build outputs). Keep that one job even when its pages are titled like speed claims or say the line does it automatically: turning it on and relying on it is the job. List every page that teaches it in "pages".
- <other_lines> are the company's other lines. Leave their jobs out.
- "importance": 4 = the main reason people use this line; 3 = most of its users do it; 2 = some do; 1 = rare.
- "surfaces": the ids from <surfaces> on which the documents show this job can be done. Only what the documents show; an empty list when they show none.
- "serves": the id of the one situation in <situations> this job most directly answers, or null when it answers none of them.
- "needs_first": what must already exist inside the product before this job can be done, when the documents say so, as a short noun phrase ("a verified sending domain"); otherwise null. An account, a login or an API key is never a needs_first.
- "document" is the id of one document, and "quote" is one sentence, heading or list line from it that shows people do this job with this line, copied character for character, 3 to 40 words. Find the quote first, then write the job from it.
- "pages": the addresses of documentation pages that teach this job, copied exactly from links in the documents; an empty list when the documents link none.
- List every job the documents show for this line, and nothing they do not show.`;
}

const ANSWER_FORMAT = `Answer with one JSON object and nothing else:
{"jobs":[{"document":id,"quote":string,"name":string,"importance":1|2|3|4,"surfaces":[id],"serves":id|null,"needs_first":string|null,"pages":[string]}]}`;

// Synthetic documents. Keep each quoted passage identical to its source below.
const EXAMPLES: readonly { readonly domain: string; readonly text: string }[] =
  [
    {
      domain: 'example.com',
      text: `<example company="example.com">
<line>Transactional email: "Deliver account alerts and purchase confirmations"</line>
<other_lines>Broadcasts</other_lines>
<understanding>
category: email API (send email from an application)
audience: developers
<situations>
s1: an application sends its email through a provider the team wants to leave. Wants: the application sending through a new provider
</situations>
</understanding>
<surfaces>
u1: api, api.example.com
u2: sdk, npm:example-mail
u3: cli, npm:example-mail-cli
u4: mcp_server, mcp.example.com/mcp
u5: web_app, example.com/login
</surfaces>
<document id="d1" source="https://example.com/llms.txt" kind="docs_index">
- Deliver account alerts and purchase confirmations via \`POST https://api.example.com/emails\` with an API key or call the Example Mail SDK.
- Route incoming messages to a webhook by changing your domain's MX records.
- In the sender panel you can verify a domain, rotate API keys and inspect delivery receipts.
## Setup
First verify a sending domain, then install the SDK and send a sample receipt. Follow the migration checklist to move your application from a previous mail service.
- [Setup guide for agents](https://example.com/setup.md)
</document>
<answer>
{"jobs":[
 {"document":"d1","quote":"Deliver account alerts and purchase confirmations via \`POST https://api.example.com/emails\` with an API key or call the Example Mail SDK.","name":"send an email","importance":4,"surfaces":["u1","u2"],"serves":null,"needs_first":"a verified sending domain","pages":[]},
 {"document":"d1","quote":"In the sender panel you can verify a domain, rotate API keys and inspect delivery receipts.","name":"verify a sending domain","importance":3,"surfaces":[],"serves":null,"needs_first":null,"pages":[]},
 {"document":"d1","quote":"Follow the migration checklist to move your application from a previous mail service.","name":"move email sending over from another provider","importance":2,"surfaces":[],"serves":"s1","needs_first":null,"pages":["https://example.com/setup.md"]},
 {"document":"d1","quote":"Route incoming messages to a webhook by changing your domain's MX records.","name":"receive inbound email","importance":2,"surfaces":[],"serves":null,"needs_first":null,"pages":[]}]}
</answer>
<why>
"rotate API keys" and "with an API key" are getting access, so they are no job and no needs_first. "send an email" lists the API and the SDK because its own sentence names them; the documents do not show it on the other surfaces. "a verified sending domain" comes from the setup order: verify a sending domain, then send the first email.
</why>
</example>`,
    },
    {
      domain: 'build.example.net',
      text: `<example company="build.example.net">
<line>Example Build runners: "Run GitHub Actions in parallel on Example Build"</line>
<other_lines>[code]forge, Proof</other_lines>
<understanding>
category: runners for GitHub Actions (run GitHub Actions jobs faster and for less)
<situations>
s1: CI jobs sit in a queue waiting for a runner before they start. Wants: jobs that start as soon as they are triggered
s2: pull requests wait a long time on builds and tests before anyone can review them. Wants: build and test results on a pull request within minutes
</situations>
</understanding>
<surfaces>
u1: web_app, app.build.example.net
</surfaces>
<document id="d1" source="https://www.build.example.net/" kind="homepage">
Move GitHub Actions jobs to our lower-cost runners by editing one workflow setting:
- runs-on: ubuntu-latest
#### Inspect a workflow run
[Explore console](https://app.build.example.net/)
###### Find a failed step
Search every CI log for the first occurrence of a failure.
#### Example Build promises shorter review cycles
</document>
<document id="d2" source="https://docs.build.example.net/llms.txt" kind="docs_index">
- [Dependency archive](https://docs.build.example.net/buildrunner-caching/dependencies-actions.md): Example Build stores a dependency cache for the next workflow run
- [Docker layer archive](https://docs.build.example.net/buildrunner-caching/docker-builds.md): Keep Docker layers for the next image build
- [Container startup](https://docs.build.example.net/buildrunner-caching/docker-container-caching.md): Reuse a cached Docker image instead of downloading it again
- [Checkout reuse](https://docs.build.example.net/buildrunner-caching/git-checkout-caching.md): Start from the previous checkout and fetch only new commits
- [Go Build Caching](https://docs.build.example.net/buildrunner-caching/go-build-caching.md): Reuse the Go compiler cache on the next run
- [Why [code]forge](https://docs.build.example.net/codeforge/why.md): Does closing your laptop interrupt a coding agent halfway through a change?
</document>
<answer>
{"jobs":[
 {"document":"d1","quote":"Move GitHub Actions jobs to our lower-cost runners by editing one workflow setting:","name":"run GitHub Actions jobs on Example Build runners","importance":4,"surfaces":[],"serves":"s1","needs_first":null,"pages":[]},
 {"document":"d2","quote":"Example Build stores a dependency cache for the next workflow run","name":"cache dependencies, Docker layers and builds between CI runs","importance":3,"surfaces":[],"serves":"s2","needs_first":null,"pages":["https://docs.build.example.net/buildrunner-caching/dependencies-actions.md","https://docs.build.example.net/buildrunner-caching/docker-builds.md","https://docs.build.example.net/buildrunner-caching/docker-container-caching.md","https://docs.build.example.net/buildrunner-caching/git-checkout-caching.md","https://docs.build.example.net/buildrunner-caching/go-build-caching.md"]},
 {"document":"d1","quote":"Search every CI log for the first occurrence of a failure.","name":"search CI logs to find why a job failed","importance":2,"surfaces":["u1"],"serves":null,"needs_first":null,"pages":[]}]}
</answer>
<why>
Caching dependencies, Docker layers, Docker images, Git checkouts and Go builds is one job with five pages, not five jobs: it is the same speed-up applied to different things. The first job has no surface because the documents show it done by a line in a workflow file, which is none of the listed surfaces. "Example Build promises shorter review cycles" is a claim. The [code]forge page belongs to another line.
</why>
</example>`,
    },
  ];

/**
 * A job lister's answer, the widest shape: `surfaces` is absent when the
 * line has no surface and `serves` when it has no situation, because a
 * closed set with no values is not a valid schema.
 */
export interface JobListerAnswer {
  readonly jobs: readonly {
    readonly document: string;
    readonly quote: string;
    readonly name: string;
    readonly importance: 1 | 2 | 3 | 4;
    readonly surfaces?: readonly string[] | undefined;
    readonly serves?: string | null | undefined;
    readonly needs_first: string | null;
    readonly pages: readonly string[];
  }[];
}

/**
 * The job lister's answer, its closed sets the ids it was given. One
 * definition is both what is sent as structured output and what reads the
 * answer.
 */
export function jobListerAnswerSchema(ids: {
  readonly documents: readonly string[];
  readonly surfaces: readonly string[];
  readonly situations: readonly string[];
}): z.ZodType<JobListerAnswer> {
  const common = {
    document: z.enum(ids.documents),
    quote: z.string(),
    name: z.string(),
    importance: z.literal([1, 2, 3, 4]),
  };
  const tail = {
    needs_first: z.string().nullable(),
    pages: z.array(z.string()),
  };
  const surfaces = () => z.array(z.enum(ids.surfaces));
  const serves = () => z.enum(ids.situations).nullable();
  const hasSurfaces = ids.surfaces.length > 0;
  const hasSituations = ids.situations.length > 0;
  const job =
    hasSurfaces && hasSituations
      ? z.strictObject({
          ...common,
          surfaces: surfaces(),
          serves: serves(),
          ...tail,
        })
      : hasSurfaces
        ? z.strictObject({ ...common, surfaces: surfaces(), ...tail })
        : hasSituations
          ? z.strictObject({ ...common, serves: serves(), ...tail })
          : z.strictObject({ ...common, ...tail });
  return z.strictObject({ jobs: z.array(job) });
}

export function jobListerOutputSchema(
  ids: Parameters<typeof jobListerAnswerSchema>[0],
) {
  return answerJsonSchema(jobListerAnswerSchema(ids));
}

/** What the job lister is told of one line. */
export interface JobListerInput {
  readonly company: { readonly name: string; readonly domain: string };
  readonly line: { readonly name: string; readonly line: string | null };
  readonly otherLines: readonly string[];
  /** What the site reader said of the line; null when it said nothing. */
  readonly category: {
    readonly category: string;
    readonly need: string;
  } | null;
  readonly audiences: readonly string[];
  /** The line's situations, in id order (`s1…`). */
  readonly situations: readonly {
    readonly id: string;
    readonly text: string;
    readonly wants: string;
  }[];
  /** The line's surfaces, in id order (`u1…`). */
  readonly surfaces: readonly {
    readonly id: string;
    readonly kind: string;
    readonly address: string;
  }[];
  /** The line's documents, each quoted with its id (`quotedDocument`). */
  readonly documents: string;
  readonly layout: ListLayout;
  /** What was wrong with the last answer; empty on the first ask. */
  readonly problems: readonly string[];
  /** Whether one of the line's documents is a signed-in view of the product. */
  readonly signedIn: boolean;
}

/**
 * The job lister's messages in the given layout. A part with nothing to say
 * is left out with its tags; the example and the wrong real ones of the
 * company being read are left out.
 */
export function jobListerMessages(input: JobListerInput) {
  const { line } = input;
  const understanding = [
    ...(input.category === null
      ? []
      : [`category: ${input.category.category} (${input.category.need})`]),
    ...(input.audiences.length === 0
      ? []
      : [`audience: ${input.audiences.join('; ')}`]),
    ...(input.situations.length === 0
      ? []
      : [
          `<situations>\n${input.situations
            .map(({ id, text, wants }) => `${id}: ${text}. Wants: ${wants}`)
            .join('\n')}\n</situations>`,
        ]),
  ];
  const parts = [
    `<line>${line.line === null ? line.name : `${line.name}: "${line.line}"`}</line>`,
    ...(input.otherLines.length === 0
      ? []
      : [`<other_lines>${input.otherLines.join(', ')}</other_lines>`]),
    ...(understanding.length === 0
      ? []
      : [`<understanding>\n${understanding.join('\n')}\n</understanding>`]),
    ...(input.surfaces.length === 0
      ? []
      : [
          `<surfaces>\n${input.surfaces
            .map(({ id, kind, address }) => `${id}: ${kind}, ${address}`)
            .join('\n')}\n</surfaces>`,
        ]),
  ];
  return input.layout({
    identity: IDENTITY,
    rules: rules(input.company.domain, input.signedIn),
    schema: ANSWER_FORMAT,
    examples: EXAMPLES.filter(({ domain }) => domain !== input.company.domain)
      .map(({ text }) => text)
      .join('\n\n'),
    documents: input.documents,
    question: withProblems(
      `${parts.join('\n')}\n\nBased on the documents above, list the jobs a person does with ${input.company.name}'s ${line.name}, as JSON.`,
      input.problems,
    ),
  });
}
