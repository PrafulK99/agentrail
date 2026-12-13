import { z } from 'zod';

import {
  DATA_RULE,
  answerJsonSchema,
  withProblems,
  type ListLayout,
} from './list-prompts.js';

/**
 * The site reader:
 * one call per company, after the profile, over the company's own picked
 * pages. For every line the profile named it says what kind of thing the
 * line is, who uses it, and the situations that send a person to it, each
 * row citing a document by id and quoting its sentence, which code then
 * looks for in that document.
 *
 * No model and no provider is named here: the composition root picks both
 * from the role's configured route and hands the layout in.
 */

const IDENTITY = `You read a company's own web pages and report, for each of its product lines, what kind of thing the line is, who uses it, and what situation a person is in when they go looking for something like it. You report only what the pages say.`;

/**
 * The "stop something" example, and the company it comes from (the machines.example.org
 * homepage), left out for that company so it never reads its own sentence.
 */
const STOP_EXAMPLE = {
  domain: 'machines.example.org',
  text: ' ("Stop rebuilding the same environment. Share one across your team.")',
};

/** What a service does for its customer, from the example.org Cloud & DevOps page; left out for that company. */
const SERVICE_EXAMPLE = {
  domain: 'example.org',
  text: ' ("Review cloud configuration, CI/CD, monitoring, backup and recovery.")',
};

function rules(domain: string): string {
  const stopExample = domain === STOP_EXAMPLE.domain ? '' : STOP_EXAMPLE.text;
  const serviceExample =
    domain === SERVICE_EXAMPLE.domain ? '' : SERVICE_EXAMPLE.text;
  return `Rules:
- ${DATA_RULE}
- Use only the documents. They are the only evidence: after you answer, a program looks for every quote in the document you name, and a row whose quote is not there is thrown away. Leave out anything the documents do not say, even when you know it about this company. Empty lists are the correct answer for pages that say little.
- <lines> lists the company's product lines. Every row's "line" is one of them, copied exactly. Never add a line.
- Every row starts with where it comes from. "document" is the id of one document. "quote" is one sentence, heading or list line from that document that says what the row says, copied character for character, 3 to 40 words. Copy it: do not join text from two places, correct it, or cut words out of the middle. Find the quote first, then write the row from it.
- Give each row to the line the passage is about. A passage about the whole company counts for a line only when what it says is plainly that line ("Example Mail is the email API for developers" is about the email-sending line). A passage that is about every line or none ("For independent developers and large engineering departments") is left out.
- categories: at most one row per line. "category" is the kind of thing the line is, in the words a buyer would type to find one, two to five words ("email API", "runners for GitHub Actions"). "need" is the need it answers, one short clause.
- audiences: who uses the line, as the documents describe them: a role, a team or a kind of company. One row per group. Customer logos, a customer's name and a count of users are not an audience.
- situations: a situation is the state a person is in before they have heard of this company: something is going wrong for them, or there is something they are trying to get done. "situation" says it from that person's side in one plain sentence. Do not use the company's name in it, because the sentence is later used to write a question from someone who has never heard of the company. "wants" is what that person wants to end up with, one short clause.
  Pages state situations as: a problem the page says the line removes ("never ... again", "no more ...", "tired of ...", "instead of ..."), a sentence telling the reader to stop doing something${stopExample}, a question a heading asks the reader, a use-case section, a sentence about switching from something else.
  List every situation the documents state for each line; a use-case section or a list of problems usually states several.
  These are not situations: a feature or a number ("40x faster Docker Builds"); praise or a count ("Our customers rate us five stars"); a step in using the product ("Link a repository and assign a ticket."); what a service does for its customer${serviceExample}; a price; a question from someone who already uses the product ("Where do i find the code for collecting my package").
  One row per situation: when several passages say the same situation, quote the clearest one.`;
}

const ANSWER_FORMAT = `Answer with one JSON object and nothing else:
{"categories":[{"document":id,"quote":string,"line":string,"category":string,"need":string}],
 "audiences":[{"document":id,"quote":string,"line":string,"audience":string}],
 "situations":[{"document":id,"quote":string,"line":string,"situation":string,"wants":string}]}`;

// Synthetic documents. Keep each quoted passage identical to its source below.
const EXAMPLES: readonly { readonly domain: string; readonly text: string }[] =
  [
    {
      domain: 'build.example.net',
      text: `<example company="build.example.net">
<lines>
- Example Build runners: "Run GitHub Actions in parallel on Example Build"
- [code]forge: "Does closing your laptop interrupt a coding agent halfway through a change?"
- Proof: "Review screen captures recorded for each proposed change."
</lines>
<document id="d1" source="https://www.build.example.net/" kind="homepage">
### A runner pool for GitHub Actions
Move GitHub Actions jobs to our lower-cost runners by editing one workflow setting:
Our customers rate us five stars
#### Eight cores per runner
Each job gets its own machine until the last step finishes.
#### Example Build promises shorter review cycles
Reviewers often wait an hour for a pull request to finish building and testing.
##### Reserve a worker
A queued CI job can spend twenty minutes waiting for a free runner.
</document>
<document id="d2" source="https://www.build.example.net/pricing" kind="pricing">
### Estimate your monthly runner bill
Compare rates per build minute. For independent developers and large engineering departments.
</document>
<document id="d3" source="https://docs.build.example.net/llms.txt" kind="docs_index">
- [Why [code]forge](https://docs.build.example.net/codeforge/why.md): Does closing your laptop interrupt a coding agent halfway through a change?
- [Get started](https://docs.build.example.net/codeforge/get-started.md): Link a repository and assign a ticket.
- [Proof](https://docs.build.example.net/proof/overview.md): Verify a pull request by comparing screenshots beside the patch.
</document>
<answer>
{"categories":[
 {"document":"d1","quote":"Move GitHub Actions jobs to our lower-cost runners by editing one workflow setting:","line":"Example Build runners","category":"runners for GitHub Actions","need":"run GitHub Actions jobs faster and for less"},
 {"document":"d3","quote":"Verify a pull request by comparing screenshots beside the patch.","line":"Proof","category":"pull request verification","need":"see that a pull request does what it claims before merging"}],
"audiences":[],
"situations":[
 {"document":"d1","quote":"A queued CI job can spend twenty minutes waiting for a free runner.","line":"Example Build runners","situation":"CI jobs sit in a queue waiting for a runner before they start","wants":"jobs that start as soon as they are triggered"},
 {"document":"d1","quote":"Reviewers often wait an hour for a pull request to finish building and testing.","line":"Example Build runners","situation":"pull requests wait a long time on builds and tests before anyone can review them","wants":"build and test results on a pull request within minutes"},
 {"document":"d3","quote":"Does closing your laptop interrupt a coding agent halfway through a change?","line":"[code]forge","situation":"a coding agent stops working on its task when the laptop it runs on is closed","wants":"an agent that keeps working with the laptop closed"}]}
</answer>
<why>
"Eight cores per runner" is a feature and "Our customers rate us five stars" is praise, so neither is a situation. "For independent developers and large engineering departments" is about every line, so it is no line's audience. "Link a repository and assign a ticket." is a step.
</why>
</example>`,
    },
    {
      domain: 'example.com',
      text: `<example company="example.com">
<lines>
- Transactional email: "Deliver account alerts and purchase confirmations"
- Broadcasts: "Use the visual editor in Example Mail Broadcasts to email an entire subscriber list."
</lines>
<document id="d1" source="https://example.com/llms.txt" kind="docs_index">
# Example Mail
> Developers use the Example Mail API to send mail from their applications. One endpoint handles receipts and newsletters.
## Setup
First verify a sending domain, then install the SDK and send a sample receipt. Follow the migration checklist to move your application from a previous mail service.
</document>
<document id="d2" source="https://example.com/features/broadcasts" kind="page of Broadcasts">
Example Mail Broadcasts for senders who do not write code
# Publish a newsletter
Use the visual editor in Example Mail Broadcasts to email an entire subscriber list.
</document>
<answer>
{"categories":[
 {"document":"d1","quote":"Developers use the Example Mail API to send mail from their applications.","line":"Transactional email","category":"email API","need":"send email from an application"},
 {"document":"d2","quote":"Use the visual editor in Example Mail Broadcasts to email an entire subscriber list.","line":"Broadcasts","category":"email marketing broadcasts","need":"send one email to a whole contact list"}],
"audiences":[
 {"document":"d1","quote":"Developers use the Example Mail API to send mail from their applications.","line":"Transactional email","audience":"developers"},
 {"document":"d2","quote":"Example Mail Broadcasts for senders who do not write code","line":"Broadcasts","audience":"people who send email to a contact list without writing code"}],
"situations":[
 {"document":"d1","quote":"Follow the migration checklist to move your application from a previous mail service.","line":"Transactional email","situation":"an application sends its email through a provider the team wants to leave","wants":"the application sending through a new provider"}]}
</answer>
<why>
"One endpoint handles receipts and newsletters." says what the product does; it is not a state someone is in before they find it.
</why>
</example>`,
    },
    {
      domain: 'parcel.example.org',
      text: `<example company="parcel.example.org">
<lines>
- Parcelbox
</lines>
<document id="d1" source="https://parcel.example.org/" kind="homepage">
# Parcelbox i Sverige
- English
</document>
<document id="d2" source="https://parcel.example.org/sitemap.xml/se" kind="sitemap (titles derived from the URL)">
- [What is parcelbox](https://parcel.example.org/sv-SE/help/what-is-parcelbox)
- [How much does parcelbox cost](https://parcel.example.org/sv-SE/help/how-much-does-parcelbox-cost)
- [Where do i find the code for collecting my package](https://parcel.example.org/sv-SE/help/where-do-i-find-the-code-for-collecting-my-package)
</document>
<answer>
{"categories":[],"audiences":[],"situations":[]}
</answer>
<why>
These pages do not say what Parcelbox is, who uses it or what sends people to it. The help titles are questions from people who already use it. Empty lists are the correct answer.
</why>
</example>`,
    },
  ];

/**
 * The site reader's answer: every row's line one of `lines` and its
 * document one of `documentIds`. One definition is both what is sent as
 * structured output and what reads the answer.
 */
export function siteReaderAnswerSchema(
  lines: readonly string[],
  documentIds: readonly string[],
) {
  const document = z.enum(documentIds);
  const line = z.enum(lines);
  return z.strictObject({
    categories: z.array(
      z.strictObject({
        document,
        quote: z.string(),
        line,
        category: z.string(),
        need: z.string(),
      }),
    ),
    audiences: z.array(
      z.strictObject({
        document,
        quote: z.string(),
        line,
        audience: z.string(),
      }),
    ),
    situations: z.array(
      z.strictObject({
        document,
        quote: z.string(),
        line,
        situation: z.string(),
        wants: z.string(),
      }),
    ),
  });
}
export type SiteReaderAnswer = z.infer<
  ReturnType<typeof siteReaderAnswerSchema>
>;

export function siteReaderOutputSchema(
  lines: readonly string[],
  documentIds: readonly string[],
) {
  return answerJsonSchema(siteReaderAnswerSchema(lines, documentIds));
}

/** A line as the question lists it: its name, and the line the profile quoted for it. */
export interface SiteReaderLine {
  readonly name: string;
  /** Null for a line the profile quoted nothing for. */
  readonly line: string | null;
}

/**
 * The site reader's messages in the given layout. The example whose company
 * is the one being read, and that company's sentence in the rules, are left
 * out, so a company never sees its own pages as an example.
 */
export function siteReaderMessages(input: {
  readonly domain: string;
  readonly lines: readonly SiteReaderLine[];
  /** The picked pages, each quoted with its id (`quotedDocument`). */
  readonly documents: string;
  readonly layout: ListLayout;
  /** What was wrong with the last answer; empty on the first ask. */
  readonly problems: readonly string[];
}) {
  const lines = input.lines
    .map(({ name, line }) =>
      line === null ? `- ${name}` : `- ${name}: "${line}"`,
    )
    .join('\n');
  return input.layout({
    identity: IDENTITY,
    rules: rules(input.domain),
    schema: ANSWER_FORMAT,
    examples: EXAMPLES.filter(({ domain }) => domain !== input.domain)
      .map(({ text }) => text)
      .join('\n\n'),
    documents: input.documents,
    question: withProblems(
      `<lines>\n${lines}\n</lines>\n\nBased on the documents above, list the categories, audiences and situations of the product lines of the company whose website is ${input.domain}, as JSON.`,
      input.problems,
    ),
  });
}
