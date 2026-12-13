import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
} from '../auth-tenancy/common.js';

/**
 * Agent journeys on the public leaderboard:
 * a real agent given one task about a company, every request it made, and
 * what code works out from them. Read by anyone with no sign-in.
 */

/** The tasks a journey can be given. */
export const AGENT_JOURNEY_TASKS = [
  'understand_product',
  'find_pricing',
  'get_started',
  'api_docs',
  'create_account',
  'get_support',
] as const;

/**
 * What started a journey: a public scan of the company (scheduled, an
 * operator's rescan or a visitor's scan), or a visitor choosing a
 * task.
 */
export const AGENT_JOURNEY_TRIGGERS = [
  'scheduled',
  'operator_rescan',
  'visitor_scan',
  'visitor_task',
] as const;

export const AGENT_JOURNEY_STATES = ['waiting', 'running', 'ended'] as const;

/**
 * How a journey ended: the agent gave its final answer, or ended without one;
 * `failed` is our side breaking, and such a journey is never shown.
 */
export const AGENT_JOURNEY_ENDINGS = [
  'answered',
  'not_answered',
  'failed',
] as const;

/** How the agent came to open a page. */
export const AGENT_JOURNEY_PAGE_SOURCES = [
  /** The company's site named in the task, at its root. */
  'task',
  /** Among the results of an earlier search. */
  'search_result',
  /** Linked from a page it read earlier. */
  'page_link',
  /** None of these: the agent typed the address itself. */
  'typed',
] as const;

/** The kinds of the company's pages a journey can reach. */
export const AGENT_JOURNEY_PAGE_KINDS = [
  'homepage',
  'pricing',
  'docs',
] as const;

const taskSchema = z.enum(AGENT_JOURNEY_TASKS);

/** One request the site answered, as the network saw it. */
const hopSchema = z
  .object({
    url: z.string().min(1),
    /** Null when no answer came: `error` says why. */
    status: z.number().int().nullable(),
    /** Where a redirect sent it. */
    location: z.string().min(1).nullable(),
    contentType: z.string().min(1).nullable(),
    bytes: z.number().int().min(0).nullable(),
    /**
     * Why no answer came, or why the page that came could not be read, as a
     * sentence for the reader ("The site's address could not be found.").
     * Never the network error's own text.
     */
    error: z.string().min(1).nullable(),
  })
  .strict()
  .meta({ id: 'AgentJourneyHop' });

const searchStepSchema = z
  .object({
    kind: z.literal('search'),
    query: z.string(),
    /** The addresses the search returned, in its order. */
    results: z.array(z.string().min(1)),
    /** The search tool's own error, when it failed. */
    error: z.string().min(1).nullable(),
    /** Until its result arrives. */
    pending: z.boolean(),
  })
  .strict()
  .meta({ id: 'AgentJourneySearchStep' });

const pageStepSchema = z
  .object({
    kind: z.literal('page'),
    /** The address the agent asked for. */
    url: z.string().min(1),
    found: z.enum(AGENT_JOURNEY_PAGE_SOURCES),
    /** Every request the site sent it through, in order. */
    hops: z.array(hopSchema),
    /**
     * `loaded`: the last request answered 2xx. `failed`: 4xx, 5xx, no answer,
     * a page that could not be read, or the agent's tool refused it.
     * `sent_elsewhere`: redirected to another site, which the agent's tool
     * hands back instead of following. `reused`: the agent read it again from its own earlier fetch, so no
     * request went out. `pending`: not answered yet.
     */
    outcome: z.enum([
      'loaded',
      'failed',
      'sent_elsewhere',
      'reused',
      'pending',
    ]),
    /**
     * The agent's tool's own error, when it refused or failed the page; or,
     * when the site gave no answer or its page could not be read, the last
     * hop's sentence saying why.
     */
    error: z.string().min(1).nullable(),
    /** What the site sent: markdown, a web page, or something else. */
    format: z.enum(['markdown', 'html', 'other']).nullable(),
    /** On the company's own site (its domain or a subdomain of it). */
    ownSite: z.boolean(),
    kinds: z.array(z.enum(AGENT_JOURNEY_PAGE_KINDS)),
  })
  .strict()
  .meta({ id: 'AgentJourneyPageStep' });

export const agentJourneyStepSchema = z
  .discriminatedUnion('kind', [searchStepSchema, pageStepSchema])
  .meta({ id: 'AgentJourneyStep' });

/** A journey in a company's list: enough to choose one to open. */
export const agentJourneySummarySchema = z
  .object({
    id: canonicalUuidSchema,
    task: taskSchema,
    state: z.enum(AGENT_JOURNEY_STATES),
    /** Never `failed`: a journey our side failed is not shown. */
    ending: z.enum(['answered', 'not_answered']).nullable(),
    createdAt: canonicalDateTimeSchema,
    endedAt: canonicalDateTimeSchema.nullable(),
  })
  .strict()
  .meta({ id: 'AgentJourneySummary' });

/** A journey, step by step, read again and again while it runs. */
export const agentJourneySchema = agentJourneySummarySchema
  .extend({
    companyDomain: z.string().min(1),
    /**
     * When the agent started; null while the journey waits. Its duration is
     * from here to `endedAt`: `createdAt` also counts the wait to start.
     */
    startedAt: canonicalDateTimeSchema.nullable(),
    /**
     * The task's question, as the company's page shows it; null while the
     * journey waits to start. Never what else the agent was given.
     */
    question: z.string().min(1).nullable(),
    steps: z.array(agentJourneyStepSchema),
    /** Worked out from the steps, never from the agent's words. */
    facts: z
      .object({
        openedOwnSite: z.boolean(),
        pageKinds: z.array(z.enum(AGENT_JOURNEY_PAGE_KINDS)),
        /** The position in `steps` of the first one that failed. */
        firstFailedStep: z.number().int().min(0).nullable(),
      })
      .strict(),
  })
  .strict()
  .meta({ id: 'AgentJourney' });

/**
 * A company's journeys: each task's latest one that ran, and any waiting or
 * running.
 */
export const agentJourneyListSchema = z
  .object({ items: z.array(agentJourneySummarySchema) })
  .strict()
  .meta({ id: 'AgentJourneyList' });

export const agentJourneyParamsSchema = z
  .object({ journeyId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'AgentJourneyParams' });

/** A visitor's choice of task on a company's page. */
export const agentJourneyStartRequestSchema = z
  .object({ task: taskSchema })
  .strict()
  .meta({ id: 'AgentJourneyStartRequest' });

/** Started now, or the task's journey already running, joined. */
export const agentJourneyStartSchema = z
  .object({
    started: z.boolean(),
    journey: z
      .object({
        id: canonicalUuidSchema,
        state: z.enum(AGENT_JOURNEY_STATES),
      })
      .strict(),
  })
  .strict()
  .meta({ id: 'AgentJourneyStart' });

export type AgentJourneyTask = z.infer<typeof taskSchema>;
export type AgentJourneyStep = z.infer<typeof agentJourneyStepSchema>;
export type AgentJourneySummary = z.infer<typeof agentJourneySummarySchema>;
export type AgentJourney = z.infer<typeof agentJourneySchema>;
export type AgentJourneyList = z.infer<typeof agentJourneyListSchema>;
export type AgentJourneyStart = z.infer<typeof agentJourneyStartSchema>;
export type AgentJourneyStartRequest = z.infer<
  typeof agentJourneyStartRequestSchema
>;
