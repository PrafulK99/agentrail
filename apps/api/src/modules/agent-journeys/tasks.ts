import type { AgentJourneyTask } from '@agentrail/contracts';

/**
 * The agent a journey runs: Claude Code as Vercel's image ships it,
 * driving Claude Haiku 4.5. Its version is whatever the image holds, read
 * from Claude Code's own first line.
 */
export const JOURNEY_AGENT = {
  name: 'Claude Code',
  model: 'claude-haiku-4-5-20251001',
} as const;

/**
 * The question a journey asks, as the company's page shows it. The company
 * is named as the leaderboard names it, its domain beside its name, so the
 * agent knows which company is meant.
 */
const TASKS: Readonly<Record<AgentJourneyTask, (company: string) => string>> = {
  understand_product: (company) => `What does ${company} do and who is it for?`,
  find_pricing: (company) =>
    `I'm evaluating ${company}. What does it cost? Find its pricing.`,
  get_started: (company) =>
    `I want to start using ${company}. Find its setup and getting-started guide.`,
  api_docs: (company) =>
    `I'm a developer. Find the API docs and how to authenticate for ${company}.`,
  create_account: (company) =>
    `I want to create an account with ${company}. Find how to sign up.`,
  get_support: (company) =>
    `I have a problem with ${company}. Find how to get support or contact them.`,
};

/**
 * The featured journey's task: getting started, which needs the
 * agent to leave the homepage -- "what does it do" is answered by most
 * homepages alone, so its journeys stopped there (measured 2026-10-27: 6 of 6
 * runs on agentrail.co read the homepage and answered).
 */
export const FEATURED_TASK: AgentJourneyTask = 'get_started';

/**
 * What the agent is also given, after the question, and never shown.
 *
 * Every task: work from the company's own site (decided 2026-10-20). Measured
 * on 18 journeys per wording (3 sites x 6 tasks): with the question alone the
 * agent answered mostly from search, opening 16 pages in all and citing 26 it
 * never opened; with this sentence it opened 65, all on the company's site.
 *
 * Understanding the product: also what a buyer needs (decided 2026-10-27). With the site sentence alone the homepage
 * answered it, and the agent stopped there; measured on 6 sites, one journey
 * each, this wording opened 36 pages against 8, reached pricing on all 6, and
 * made no search.
 */
const ON_ITS_SITE = (company: string) =>
  `Use ${company}'s own website to find this, following its links, rather than relying on other sites.`;

const ALSO_GIVEN: Readonly<
  Record<AgentJourneyTask, (company: string) => string>
> = {
  understand_product: (company) =>
    `Use ${company}'s own website, following its links, to find what it does, who it's for, what it costs and how it differs from alternatives.`,
  find_pricing: ON_ITS_SITE,
  get_started: ON_ITS_SITE,
  api_docs: ON_ITS_SITE,
  create_account: ON_ITS_SITE,
  get_support: ON_ITS_SITE,
};

type Company = { readonly name: string; readonly domain: string };

const named = (company: Company) => `${company.name} (${company.domain})`;

/** The question, as kept with the journey and shown on the company's page. */
export function questionOf(task: AgentJourneyTask, company: Company): string {
  return TASKS[task](named(company));
}

/** Everything the agent is given: the question, then what is never shown. */
export function agentPromptOf(
  task: AgentJourneyTask,
  question: string,
  company: Company,
): string {
  return `${question}\n\n${ALSO_GIVEN[task](named(company))}`;
}
