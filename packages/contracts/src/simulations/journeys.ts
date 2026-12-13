import { z } from 'zod';

import { canonicalUuidSchema } from '../auth-tenancy/common.js';

/**
 * A run's journey: one attempt's steps
 * in the order the agent took them, grouped into stages by fixed rules. It is
 * worked out from the stored record each time it is read; nothing here is
 * stored.
 */

/**
 * Every stage a journey can have. An Experience run has understand → finish;
 * a Preference run has research, compare, decide, then install → finish when
 * it goes on to build with its choice.
 */
export const SIMULATION_JOURNEY_STAGES = [
  'understand',
  'research',
  'compare',
  'decide',
  'install',
  'build',
  'verify',
  'finish',
] as const;

export const simulationJourneyStageSchema = z.enum(SIMULATION_JOURNEY_STAGES);

/**
 * What a step did, read by the rules from the call it made: the words a
 * reader sees are built from this, the count and the call's input.
 */
export const SIMULATION_JOURNEY_ACTIONS = [
  'read_project',
  'read_package_docs',
  'web_search',
  'web_fetch',
  'browse',
  'mcp_call',
  'install',
  'check',
  'edit_files',
  'command',
  'message',
  'final_answer',
] as const;

export const simulationJourneyActionSchema = z.enum(SIMULATION_JOURNEY_ACTIONS);

/** Which check a `check` step ran, from the rule that matched its command. */
export const SIMULATION_JOURNEY_CHECKS = [
  'tests',
  'build',
  'lint',
  'typecheck',
  'start_app',
  'call_app',
  'run_app_code',
] as const;

export const simulationJourneyCheckSchema = z.enum(SIMULATION_JOURNEY_CHECKS);

/**
 * Where the agent got a page's address, from what it had received before the
 * call: the prompt, a search's results, a file or a command's output, a link
 * in an earlier page, or none of them.
 */
export const SIMULATION_JOURNEY_SOURCES = [
  'task',
  'search_result',
  'command_output',
  'page_link',
  'typed',
] as const;

export const simulationJourneySourceSchema = z.enum(SIMULATION_JOURNEY_SOURCES);

/**
 * Whose site a page is on, from the run's Brand Vault version: one of the
 * workspace's products, one of its competitors, or anyone else's.
 */
export const simulationJourneySiteSchema = z
  .discriminatedUnion('kind', [
    z
      .object({ kind: z.literal('workspace_product'), name: z.string() })
      .strict(),
    z
      .object({
        kind: z.literal('competitor'),
        /** The competitor's Brand Vault entity (`brand_entities.id`). */
        competitorId: canonicalUuidSchema,
        name: z.string(),
      })
      .strict(),
    z.object({ kind: z.literal('other'), host: z.string() }).strict(),
  ])
  .meta({ id: 'SimulationJourneySite' });

/** A web step: the search it made, or the page it fetched and how it found it. */
export const simulationJourneyWebSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('search'), query: z.string() }).strict(),
    z
      .object({
        kind: z.literal('page'),
        url: z.string(),
        found: simulationJourneySourceSchema,
        /** Null when the address names no host. */
        site: simulationJourneySiteSchema.nullable(),
      })
      .strict(),
  ])
  .meta({ id: 'SimulationJourneyWeb' });

/**
 * Where a step happened, by a fixed rule over its call: on the agent's own
 * computer (a shell, a file, a question to the user), on the product's
 * website, its sign-up, its docs, its API or its MCP server, or anywhere
 * that is not the product's (a search, another site).
 */
export const SIMULATION_JOURNEY_SURFACES = [
  'computer',
  'website',
  'signup',
  'docs',
  'api',
  'mcp',
  'other',
] as const;

export const simulationJourneySurfaceSchema = z.enum(
  SIMULATION_JOURNEY_SURFACES,
);

/** The hosts the run's network record shows while a step ran. */
export const simulationJourneyNetworkSchema = z
  .object({
    host: z.string(),
    connections: z.number().int(),
    sent: z.number().int(),
    received: z.number().int(),
  })
  .strict()
  .meta({ id: 'SimulationJourneyNetwork' });

/**
 * One step, or consecutive steps of one action shown as one (`count`). `seq`
 * and `lastSeq` are the log's own step numbers; `startSeconds` is from the
 * first step of the attempt.
 */
export const simulationJourneyStepSchema = z
  .object({
    seq: z.number().int(),
    lastSeq: z.number().int(),
    count: z.number().int().min(1),
    startSeconds: z.number(),
    action: simulationJourneyActionSchema,
    /** The first call's tool and input as the log shows them; null for a message. */
    tool: z.string().nullable(),
    input: z.string(),
    /**
     * What the step was about, read from its call: the packages an install
     * added, the file an edit wrote, the package whose documents were read,
     * the products a compare named, the product a decide chose. A step shown
     * for several names each distinct one, joined with ", ". Null when the
     * call names none the rules can read.
     */
    subject: z.string().nullable(),
    /**
     * The project files a `read_project` step opened, relative to the
     * project folder, each distinct one in order over a step shown for
     * several; empty for every other action. Read from the call, not from
     * what it returned.
     */
    files: z.array(z.string()),
    /**
     * For a `check` step, which check it ran; null for a check no rule names
     * (Django's `manage.py check`), and for every other action.
     */
    check: simulationJourneyCheckSchema.nullable(),
    failed: z.boolean(),
    surface: simulationJourneySurfaceSchema,
    /** A search, or the page a web or browser step reached. */
    web: simulationJourneyWebSchema.nullable(),
    network: z.array(simulationJourneyNetworkSchema),
  })
  .strict()
  .meta({ id: 'SimulationJourneyStep' });

/**
 * A stage's place in the journey. Each entry is one stretch of consecutive
 * steps in it; a second entry is a return, made after `after`.
 */
export const simulationJourneyStageEntrySchema = z
  .object({
    /** The stage the agent left to come here; null for the stage's first entry. */
    after: simulationJourneyStageSchema.nullable(),
    startSeconds: z.number(),
    seconds: z.number(),
    steps: z.array(simulationJourneyStepSchema),
  })
  .strict()
  .meta({ id: 'SimulationJourneyStageEntry' });

export const simulationJourneyStageViewSchema = z
  .object({
    stage: simulationJourneyStageSchema,
    /** `reached` when the stage holds a step, `not_reached` when it holds none. */
    state: z.enum(['reached', 'not_reached']),
    /** Over every entry. */
    seconds: z.number(),
    entries: z.array(simulationJourneyStageEntrySchema),
  })
  .strict()
  .meta({ id: 'SimulationJourneyStageView' });

/**
 * What the run's browser recorded, for watching it back. Every time is in
 * seconds from the journey's first step, the clock `startSeconds` uses.
 */
export const simulationJourneyBrowserSchema = z
  .union([
    z
      .object({
        /** Whether the browser's screen recording was stored. */
        video: z.boolean(),
        /**
         * When the recording started; null when there is none, or when it
         * was stored without its start time and cannot be lined up.
         */
        videoStartSeconds: z.number().nullable(),
        /**
         * Each page the browser showed, in order: its address and its
         * screenshot's number (`screenshots/<n>.png`), null for one with none.
         */
        pages: z.array(
          z
            .object({
              seconds: z.number(),
              url: z.string(),
              screenshot: z.number().int().nullable(),
            })
            .strict(),
        ),
        /**
         * Each click, at its point on the 1280 by 800 screen, and each text
         * typed, by its length: the browser's command log keeps a typed
         * text's length and never the text, which can be a secret.
         */
        inputs: z.array(
          z.discriminatedUnion('kind', [
            z
              .object({
                seconds: z.number(),
                kind: z.literal('click'),
                x: z.number(),
                y: z.number(),
              })
              .strict(),
            z
              .object({
                seconds: z.number(),
                kind: z.literal('type'),
                characters: z.number().int(),
              })
              .strict(),
          ]),
        ),
      })
      .strict(),
    z.object({ unavailable: z.string() }).strict(),
  ])
  .meta({ id: 'SimulationJourneyBrowser' });

export const simulationJourneyResponseSchema = z
  .union([
    z
      .object({
        attempt: z.number().int(),
        /** Steps shown, each collapsed group counted once. */
        steps: z.number().int(),
        /** From the first step to the last. */
        seconds: z.number(),
        /** The stages this run has, in order. */
        stages: z.array(simulationJourneyStageViewSchema),
        /** What the network record holds and leaves out; null when none was stored. */
        networkRecorded: z.string().nullable(),
        /**
         * Stream lines that could not be read, by their position, which is
         * their step number: the runner numbers every line it writes.
         */
        damagedLines: z.array(z.number().int()),
        /** Null when the attempt had no browser. */
        browser: simulationJourneyBrowserSchema.nullable(),
      })
      .strict(),
    z.object({ unavailable: z.string() }).strict(),
  ])
  .meta({ id: 'SimulationJourneyResponse' });

export type SimulationJourneyStage = z.infer<
  typeof simulationJourneyStageSchema
>;
export type SimulationJourneyAction = z.infer<
  typeof simulationJourneyActionSchema
>;
export type SimulationJourneyCheck = z.infer<
  typeof simulationJourneyCheckSchema
>;
export type SimulationJourneySource = z.infer<
  typeof simulationJourneySourceSchema
>;
export type SimulationJourneySite = z.infer<typeof simulationJourneySiteSchema>;
export type SimulationJourneySurface = z.infer<
  typeof simulationJourneySurfaceSchema
>;
export type SimulationJourneyBrowser = z.infer<
  typeof simulationJourneyBrowserSchema
>;
export type SimulationJourneyStep = z.infer<typeof simulationJourneyStepSchema>;
export type SimulationJourneyStageView = z.infer<
  typeof simulationJourneyStageViewSchema
>;
export type SimulationJourneyResponse = z.infer<
  typeof simulationJourneyResponseSchema
>;
