import { z } from 'zod';

import { ingestEventSchema } from './event.js';

/**
 * What the browser script (`agentrail-browser`) sends, as the collector
 * checks it: its events, raw behaviour frames, and each tab's fingerprint. The script keeps the same shapes as its own types;
 * `apps/api/test/agentrail-browser-parity.test.ts` proves the version the
 * API serves agrees.
 */

/**
 * A browser event, as a public key may send it. The page cannot verify
 * anyone and has no address of its own, and anything a public key sends is
 * untrusted: so a browser event names no principal, no registration and no
 * address (the collector stamps the one the call came from), and is on the
 * browser's clock. It serves no marker either: only
 * our edge plants one, and a served marker the linker cannot read refuses
 * the workspace's whole window.
 */
export const browserEventSchema = ingestEventSchema.extend({
  surface: z.literal('browser'),
  clock: z.literal('browser'),
  // Public script callers cannot attest that a cookie was returned or
  // that a server issued a session. Keep the existing browser contract.
  session: ingestEventSchema.shape.session
    .unwrap()
    .omit({ source: true })
    .nullable(),
  // A page has no address, sees no network, no signature and no platform's
  // verdict, speaks no protocol of its own and cannot see how its own
  // request went out: a public key may claim none of them, since a verified
  // signature would name the actor and a transport the agent's harness.
  http: ingestEventSchema.shape.http
    .unwrap()
    .extend({
      requestBytes: z.null().default(null),
      responseBytes: z.null().default(null),
      tool: z.null().default(null),
    })
    .nullable(),
  actor: ingestEventSchema.shape.actor.extend({
    egress: z.null(),
    location: z.null().optional(),
    clientVersion: z.null().default(null),
    protocol: z.null().default(null),
    accept: z.null().default(null),
    fetchMetadata: z.null().default(null),
    network: z.null().default(null),
    signature: z.null().default(null),
    verifiedBot: z.null().default(null),
    transport: z.null().default(null),
  }),
  principal: z.null(),
  registration: z.null(),
  markers: ingestEventSchema.shape.markers.extend({ served: z.tuple([]) }),
  // Only the API reads an MCP request's envelope; a page claiming one would
  // be a public key writing what a tool call said.
  content: z.null().default(null),
  // Only a server SDK or the edge reads a CLI's header; a page claiming one
  // would be a public key naming a command no CLI ran.
  cli: z.null().optional(),
});
export type BrowserEvent = z.infer<typeof browserEventSchema>;

const flag = z.union([z.literal(0), z.literal(1)]);
const time = z.number().finite();
const count = z.number().int().nonnegative();
const coordinate = z.number().finite();
const id = z.string().min(1).max(256);

/** One raw behaviour event, its time last and whether it was untrusted just before (the script's `Frame`). */
export const frameSchema = z.union([
  z
    .tuple([z.literal('mm'), count, coordinate, coordinate, count, flag, time])
    .readonly(),
  z
    .tuple([
      z.enum(['md', 'mu']),
      count,
      count,
      coordinate,
      coordinate,
      flag,
      time,
    ])
    .readonly(),
  z
    .tuple([
      z.literal('ck'),
      count,
      count,
      coordinate,
      coordinate,
      flag,
      flag,
      time,
    ])
    .readonly(),
  z
    .tuple([
      z.enum(['kd', 'ku']),
      count,
      count,
      flag,
      z.union([z.literal(0), z.literal(1), z.literal(2)]),
      flag,
      time,
    ])
    .readonly(),
  z
    .tuple([
      z.enum(['sc', 'se']),
      count,
      coordinate,
      coordinate,
      z.number().min(-1).max(1),
      flag,
      time,
    ])
    .readonly(),
  z
    .tuple([
      z.literal('wh'),
      count,
      z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
      flag,
      time,
    ])
    .readonly(),
  z.tuple([z.enum(['p', 'i', 'c']), count, flag, time]).readonly(),
  z
    .tuple([
      z.literal('pd'),
      count,
      z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
      flag,
      time,
    ])
    .readonly(),
  z.tuple([z.enum(['fo', 'bl']), flag, time]).readonly(),
  z.tuple([z.literal('vs'), flag, flag, time]).readonly(),
]);
export type Frame = z.infer<typeof frameSchema>;

/** A frame's time, which every frame ends with. */
export function frameTime(frame: Frame): number {
  // Each tuple above ends with `time`; the union only knows its last field
  // as any of their fields.
  return frame[frame.length - 1] as number;
}

/** The most frames one batch holds; the script sends 400. */
export const MAX_BATCH_FRAMES = 1_000;

/** A page view's frames, a batch at a time. */
export const frameBatchSchema = z
  .object({
    id,
    page: id,
    frames: z.array(frameSchema).min(1).max(MAX_BATCH_FRAMES).readonly(),
  })
  .strict();
export type FrameBatch = z.infer<typeof frameBatchSchema>;

/** The most components one fingerprint names; the script reads 32. */
const MAX_COMPONENTS = 64;

/**
 * How deep one component may nest. The script's are a few levels at most; far
 * deeper and whatever reads a value whole runs out of stack, the comparison
 * of a resent fingerprint first and then the store.
 */
const MAX_COMPONENT_DEPTH = 32;

/** A level at a time, not recursion, for the reason it is bounded at all. */
function nestsWithinLimit(component: unknown): boolean {
  let level = [component];
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > MAX_COMPONENT_DEPTH) return false;
    level = level.flatMap((item) =>
      typeof item === 'object' && item !== null
        ? Object.values(item as Record<string, unknown>)
        : [],
    );
  }
  return true;
}

/** A tab's fingerprint: each component's value, or why it could not be read. */
export const fingerprintSchema = z
  .object({
    id,
    page: id,
    components: z
      .record(
        z.string().min(1).max(64),
        z.union([
          z.object({ value: z.unknown() }).strict(),
          z.object({ error: z.string().min(1).max(200) }).strict(),
        ]),
      )
      .refine(
        (components) => Object.keys(components).length <= MAX_COMPONENTS,
        {
          message: `A fingerprint names at most ${String(MAX_COMPONENTS)} components.`,
        },
      )
      .refine(
        (components) => Object.values(components).every(nestsWithinLimit),
        {
          message: `A fingerprint's components nest at most ${String(MAX_COMPONENT_DEPTH)} levels deep.`,
        },
      ),
  })
  .strict();
export type Fingerprint = z.infer<typeof fingerprintSchema>;
