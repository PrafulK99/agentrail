import type { QuestionModel } from '../../ports/model-client.js';
import { z } from 'zod';

import {
  DATA_RULE,
  answerJsonSchema,
  documentsFirstMessages,
} from './list-prompts.js';

/**
 * The profile question: one call
 * per company over its own lists -- the homepage with its menu and footer,
 * the pricing page, its documentation index and sitemap titles -- for the
 * company's name, its products and their surfaces, its plans and the
 * competitors its pages name.
 *
 * The text is the research-models test's profile prompt (2026-11-08, six
 * companies; `outputs/lab/research-models/scripts/prompts.mjs`), where Claude
 * Sonnet 5.5 listed products at 100% precision with no company listed as a
 * product and nothing invented, at $0.091 a call (measured). Three fields
 * were added for decisions the test did not measure: a plan's limits and
 * whether it is free and the claims the pages make, and a competitor's domain, because a competitor is keyed
 * by its own domain. The product rule is the orchestrator's of
 * 2026-11-09 (a line a customer can adopt on its own), measured on the five
 * local chain companies' captured profile documents, two runs each with
 * the example note's Dbcloud sentence: the same products on both runs for
 * all five (Example Build runners, [code]forge, Proof; Tailspin Web, Grow, Ads;
 * context.dev's nine APIs and Logo Link; one product each for parcel.example.org
 * and parcelbox-sh.example). The kept-lines rule (a line with its own docs-index
 * section or address folder, or its own menu-linked page, self-hosting
 * included) and its per-company example note were added 2026-11-20 after
 * the understanding check found Example Build Testpods and shopco
 * self-hosting dropped though the documents named them; on the seven
 * companies' captured documents it keeps both and leaves the other five
 * companies' products unchanged (one run each, measured).
 */

export const PROFILE_MODEL: QuestionModel = {
  provider: 'anthropic',
  id: 'claude-sonnet-5-5',
};

const IDENTITY = `You read a company's own web pages (homepage with its menu and footer, pricing page, documentation index) and list what the company sells, exactly as those pages state it.`;

const RULES = `Rules:
- ${DATA_RULE}
- Use only these documents. Never add a product, plan, surface or competitor the documents do not name.
- company.name is the brand name customers see, as in the page title and logo. A legal name such as "Example Software Inc" from a footer, or a former name, goes in aliases, never in name.
- A product is a line a customer can adopt on its own: it has its own entry point, its own documentation section or its own getting-started, and it is usable without the company's other lines, even when one plan covers them all and the lines share data or work better together. A menu entry that only works inside another line is a feature of that line, not a product. Something the company's own pages call a separate product is one. The company itself is never a product: never list the company's name on its own as a product. If the company sells only one line, list one product under the name the site uses for that line.
- Keep every line the documents give a place of its own, even when the homepage and most pages are about another line: a line with its own section in the documentation index (its own heading, or its own folder in the page addresses, as in docs.example.com/line-name/overview.md, even with one page), or a line with its own page offering it, linked from the menu. Running the product on the customer's own infrastructure is such a line when it has its own page. A section whose pages let a person do something the other lines do not is a line; a section whose pages only make another line faster, cheaper or easier to watch is a feature of that line, and a page that only argues for another line is not a product.
- A feature of a product (an option, a format, a setting, an endpoint, an integration) is not a product. An add-on sold on top of a plan is a plan with type "add_on", not a product. A way to use a product (its API, SDK, CLI, MCP server, dashboard) is a surface, not a product.
- surfaces: for each product, the places a customer uses it. kind is one of:
  web_app (dashboard or console the customer logs in to), api (HTTP API), cli (terminal tool), mcp_server (MCP server), plus website (marketing page), docs (documentation), sign_up (sign-up page) only when describing entry points. Never list an agent skill file (SKILL.md) as a surface: read it as a source and list the real surfaces it describes (such as the cli, api, mcp_server, or web_app it instructs agents to install or call).
  url is the surface's own address when the documents give it, else null: for api the API's base URL (https://api.example.com), for web_app the app customers log in to (often the "Log in" or "Dashboard" link), for mcp_server the server's URL. A documentation page, a marketing page, or a SKILL.md file is never the url of an api, web_app, mcp_server, or cli surface: when the documents give no other address for it, url is null. An MCP server that only serves the documentation is part of docs, not an mcp_server surface.
  A surface several products are used through (one API host, one dashboard, one CLI, one MCP server for the whole company) is listed under every product that is used through it.
- plans: every plan or tier the pricing page names (type "plan"), and every add-on (type "add_on"), with the price as written or null. free is true only when the pricing page says the plan costs nothing. limits are the plan's stated limits (for example "3,000 emails / mo"), each with an exact excerpt.
- claims: what the pages promise about the product in measurable words (speed, uptime, a number), each copied exactly.
- competitors: other companies these pages name as alternatives, comparisons, or companies customers switched from. Only names that appear in the documents. domain is the competitor's website domain when the documents link to it or name it, else null.
- Every item has source_url, the source attribute of the <document> it comes from, and excerpt, a short exact quote (3 to 15 words) copied character for character from that document that shows the item.`;

const SCHEMA = `Answer with one JSON object and nothing else:
{"company":{"name":string,"aliases":[string],"source_url":string,"excerpt":string},
 "products":[{"name":string,"source_url":string,"excerpt":string,"surfaces":[{"kind":string,"url":string|null,"source_url":string,"excerpt":string}]}],
 "plans":[{"name":string,"type":"plan"|"add_on","price":string|null,"free":boolean,"limits":[{"text":string,"excerpt":string}],"source_url":string,"excerpt":string}],
 "claims":[{"text":string,"source_url":string,"excerpt":string}],
 "competitors":[{"name":string,"domain":string|null,"source_url":string,"excerpt":string}]}`;

const EXAMPLE_INPUT = `<document source="https://example.com/" kind="homepage">
# Example Mail · Email for developers
Features
- [Inboxes](https://example.com/products/inboxes)
- [Webhooks](https://example.com/features/webhooks)
[Log in](https://example.com/login) [Get started](https://example.com/signup)
</document>
<document source="https://example.com/pricing" kind="pricing">
## Dedicated IPs - $30 / mo
### Pro Recommended
$20 / mo
50,000 emails / mo
</document>`;

const EXAMPLE_ANSWER = `{"company":{"name":"Example Mail","aliases":[],"source_url":"https://example.com/","excerpt":"# Example Mail · Email for developers"},
 "products":[{"name":"Inboxes","source_url":"https://example.com/","excerpt":"[Inboxes](https://example.com/products/inboxes)","surfaces":[
  {"kind":"website","url":"https://example.com/products/inboxes","source_url":"https://example.com/","excerpt":"[Inboxes](https://example.com/products/inboxes)"},
  {"kind":"web_app","url":"https://example.com/login","source_url":"https://example.com/","excerpt":"[Log in](https://example.com/login)"},
  {"kind":"sign_up","url":"https://example.com/signup","source_url":"https://example.com/","excerpt":"[Get started](https://example.com/signup)"}]}],
 "plans":[{"name":"Pro","type":"plan","price":"$20 / mo","free":false,"limits":[{"text":"50,000 emails / mo","excerpt":"50,000 emails / mo"}],"source_url":"https://example.com/pricing","excerpt":"### Pro Recommended"},
  {"name":"Dedicated IPs","type":"add_on","price":"$30 / mo","free":false,"limits":[],"source_url":"https://example.com/pricing","excerpt":"## Dedicated IPs - $30 / mo"}],
 "claims":[],
 "competitors":[]}`;

/**
 * Real lines a profile once dropped though its documents named them, each
 * with the company it comes from, left out for that company so it never
 * reads its own answer.
 */
const KEPT_LINES: readonly {
  readonly domain: string;
  readonly text: string;
}[] = [
  {
    domain: 'build.example.net',
    text: ` Example Build's Testpods is a product ("- [Testpods](https://docs.build.example.net/buildrunner-testpox/overview.md): Let coding agents run CI against local changes, instantly"), though its homepage is about its runners; its caching pages only make the runners faster, so caching is a feature of the runners. A menu page that only argues for another line is not a product: Example Build's "Self-hosting" menu entry ("When to move to managed CI") argues for its runners.`,
  },
  {
    domain: 'machines.example.org',
    text: ` shopco's self-hosting is a product, with its own menu link ("Self-host"), its own page and a line in its documentation index ("Self-hostable: Run shopco on your own infrastructure, any KVM-capable server."), though most of its pages are about its hosted machines.`,
  },
];

function exampleNote(domain: string): string {
  const kept = KEPT_LINES.filter((one) => one.domain !== domain)
    .map(({ text }) => text)
    .join('');
  return `In this example Webhooks is a feature, so it is not a product, and Example Mail itself is not a product. Lines a site names separately are separate products even when one plan covers them and they work together: Dbcloud's Database, Auth and Storage are three products, each with its own entry point and docs section, though one Dbcloud plan includes all three and Auth uses the Database.${kept} The example only shows the format; a real answer lists every product, surface, plan and competitor in the documents.`;
}

const quoted = { source_url: z.string(), excerpt: z.string() };

export const PROFILE_ANSWER_SCHEMA = z.strictObject({
  company: z.strictObject({
    name: z.string(),
    aliases: z.array(z.string()),
    ...quoted,
  }),
  products: z.array(
    z.strictObject({
      name: z.string(),
      ...quoted,
      surfaces: z.array(
        z.strictObject({
          kind: z.string(),
          url: z.string().nullable(),
          ...quoted,
        }),
      ),
    }),
  ),
  plans: z.array(
    z.strictObject({
      name: z.string(),
      type: z.enum(['plan', 'add_on']),
      price: z.string().nullable(),
      free: z.boolean(),
      limits: z.array(
        z.strictObject({ text: z.string(), excerpt: z.string() }),
      ),
      ...quoted,
    }),
  ),
  claims: z.array(z.strictObject({ text: z.string(), ...quoted })),
  competitors: z.array(
    z.strictObject({
      name: z.string(),
      domain: z.string().nullable(),
      ...quoted,
    }),
  ),
});
export type ProfileAnswer = z.infer<typeof PROFILE_ANSWER_SCHEMA>;

/** The answer's JSON Schema, sent as structured output. */
export const PROFILE_OUTPUT_SCHEMA = answerJsonSchema(PROFILE_ANSWER_SCHEMA);

export function profileMessages(input: {
  readonly domain: string;
  readonly documents: string;
}) {
  return documentsFirstMessages({
    identity: IDENTITY,
    rules: RULES,
    schema: SCHEMA,
    exampleInput: EXAMPLE_INPUT,
    exampleAnswer: EXAMPLE_ANSWER,
    exampleNote: exampleNote(input.domain),
    documents: input.documents,
    question: `Based on the documents above, list the company name, products with their surfaces, plans and competitors of the company whose website is ${input.domain}, as JSON.`,
  });
}
