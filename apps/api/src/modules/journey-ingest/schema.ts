import {
  browserEventSchema,
  fingerprintSchema,
  frameBatchSchema,
  ingestEventSchema,
  SURFACES,
} from '@agentrail/capture-schema';
import { z } from 'zod';
import { performanceEvidenceSchema } from '@agentrail/contracts';

/**
 * What a journey source sends to `POST /ingest/events`: the component that
 * sent it, and events in the linker's own format less what the collector
 * stamps. The source routes' schemas are in `@agentrail/contracts`; these carry
 * the linker's schema, which contracts does not depend on.
 */

export {
  journeyHashKeyReplacedSchema,
  journeySourceCreateRequestSchema,
  journeySourceCreatedSchema,
  journeySourceListResponseSchema,
  journeySourceParamsSchema,
  journeySourceRevocationResponseSchema,
  paginationQuerySchema,
  workspaceParamsSchema,
} from '@agentrail/contracts';

/** A call as its route read it, and how many fields it removed to read it. */
export interface ReceivedCall<Call> {
  readonly call: Call;
  readonly unknownFields: number;
}

/**
 * What a route declares as its body: `schema`, which stays the definition of
 * what is stored, read so that a field it does not know costs the field and
 * not the call. A newer SDK, or a new script while an old task still answers,
 * loses what this version cannot store, never its up to 500 events.
 *
 * Only that is forgiven: whatever else is wrong is still wrong once they are
 * gone, a new value of a field this version does know (a new surface) included,
 * and refuses the call. The body is the request's own, so they go in place.
 */
export function withoutUnknownFields<Call>(schema: z.ZodType<Call>) {
  return z.unknown().transform((body, context): ReceivedCall<Call> => {
    const strict = schema.safeParse(body);
    if (strict.success) return { call: strict.data, unknownFields: 0 };
    const unknown = strict.error.issues.filter(
      (issue) => issue.code === 'unrecognized_keys',
    );
    for (const { path, keys } of unknown) {
      // Zod names the object it found the field on, by the path it read.
      const holder = path.reduce<unknown>(
        (at, key) => (at as Record<PropertyKey, unknown>)[key],
        body,
      );
      for (const key of keys) Reflect.deleteProperty(holder as object, key);
    }
    const cleaned = schema.safeParse(body);
    if (cleaned.success)
      return {
        call: cleaned.data,
        unknownFields: unknown.reduce((sum, { keys }) => sum + keys.length, 0),
      };
    for (const issue of cleaned.error.issues) context.addIssue({ ...issue });
    return z.NEVER;
  });
}

/** Which capture code produced a call's events (research doc 12.2). */
const componentSchema = z
  .object({
    name: z.string().min(1).max(120),
    version: z.string().min(1).max(64),
    /** The surfaces it is set up to capture, whether or not any arrived. */
    surfaces: z.array(z.enum(SURFACES)),
  })
  .strict();

/**
 * The longest event id the collector stores. An id is part of the store's
 * primary key, and PostgreSQL refuses an index entry over about 2.7 KB; 256
 * characters are at most 1 KB, and far longer than any id a source mints.
 */
export const EVENT_ID_MAX_LENGTH = 256;

export const journeyIngestRequestSchema = z
  .object({
    component: componentSchema.extend({
      /**
       * The id of the workspace hash key the component hashes with
       * (`hashKeyIdOf` in `agentrail-core`), stamped on each event carrying
       * a hashed value; absent for a component that hashes nothing.
       */
      hashKeyId: z
        .string()
        .regex(/^[0-9a-f]{16}$/u)
        .optional(),
    }),
    events: z.array(
      ingestEventSchema.extend({
        id: z.string().min(1).max(EVENT_ID_MAX_LENGTH),
        performance: performanceEvidenceSchema.optional(),
      }),
    ),
  })
  .strict();
export type JourneyIngestRequest = z.infer<typeof journeyIngestRequestSchema>;

/** Stored for the first time, and already held under the same id. */
export const journeyIngestResultSchema = z
  .object({
    accepted: z.number().int().nonnegative(),
    duplicates: z.number().int().nonnegative(),
  })
  .strict();

/**
 * What the browser script sends to `POST /ingest/browser`, as text: its
 * source's public key (a beacon sets no header), the tab whose clock its
 * times are on, and its events, raw behaviour and fingerprints. Bounded to
 * what a page may send as it closes, so the bounds never refuse the script.
 */
export const journeyBrowserCallSchema = z
  .object({
    key: z.string().min(32).max(128),
    // A page captures the browser and nothing else: coverage is the
    // collector's to say, and a public key may not claim the rest.
    component: componentSchema.extend({
      surfaces: z.array(z.literal('browser')),
    }),
    tab: z.string().min(1).max(256),
    events: z
      .array(
        browserEventSchema.extend({
          id: z.string().min(1).max(EVENT_ID_MAX_LENGTH),
        }),
      )
      .max(200),
    behaviour: z.array(frameBatchSchema).max(40),
    fingerprints: z.array(fingerprintSchema).max(8),
  })
  .strict();
export type JourneyBrowserCall = z.infer<typeof journeyBrowserCallSchema>;

/**
 * The query of `POST /ingest/browser/payloads`: its source's public key,
 * checked before the body is read, so nobody's body is parsed before they
 * have said which source they write as.
 */
export const journeyBrowserPayloadQuerySchema = z
  .object({ key: z.string().min(32).max(128) })
  .strict();

/**
 * What the browser script sends to `POST /ingest/browser/payloads` for one
 * WebMCP tool run whose content the page's code chose to capture: the run's
 * event, and the content as the page's redact hook let it through. Sent
 * while the page is open, apart from the beacon's budget, with its key in
 * the query. The collector keeps the content only for a source whose Admin
 * turned payload capture on.
 */
export const journeyBrowserPayloadCallSchema = z
  .object({
    component: componentSchema.extend({
      surfaces: z.array(z.literal('browser')),
    }),
    tab: z.string().min(1).max(256),
    event: browserEventSchema.extend({
      id: z.string().min(1).max(EVENT_ID_MAX_LENGTH),
      kind: z.literal('agent.tool.executed'),
      webmcp: browserEventSchema.shape.webmcp.unwrap().unwrap(),
    }),
    payload: z
      .object({
        request: z.string().nullable(),
        response: z.string().nullable(),
        requestTruncated: z.boolean(),
        responseTruncated: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type JourneyBrowserPayloadCall = z.infer<
  typeof journeyBrowserPayloadCallSchema
>;

export const journeyBrowserPayloadResultSchema = z
  .object({
    events: journeyIngestResultSchema,
    /** Payloads kept, and those object storage did not take. */
    payloads: z
      .object({
        kept: z.number().int().nonnegative(),
        dropped: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();
export type JourneyBrowserPayloadResult = z.infer<
  typeof journeyBrowserPayloadResultSchema
>;

/** What a browser call stored of each, and what the workspace already held. */
export const journeyBrowserResultSchema = z
  .object({
    events: journeyIngestResultSchema,
    behaviour: journeyIngestResultSchema,
    fingerprints: journeyIngestResultSchema,
  })
  .strict();
export type JourneyBrowserResult = z.infer<typeof journeyBrowserResultSchema>;
