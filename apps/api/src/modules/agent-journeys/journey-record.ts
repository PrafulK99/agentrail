import { z } from 'zod';

/**
 * What a journey's recorder reports (`sandbox/recorder.ts`): Claude Code's
 * lines untouched, each request the recording proxy saw, and the decoded
 * pages the agent's web fetch read. Each report holds everything so far, so
 * the newest is the whole record.
 */
export const journeyRecordSchema = z
  .object({
    /** The report's own number, counting from 1: the highest is the newest. */
    report: z.number().int().min(1),
    agent: z.array(
      z
        .object({
          t: z.number(),
          stream: z.enum(['stdout', 'stderr']),
          line: z.string(),
        })
        .strict(),
    ),
    network: z.array(
      z
        .object({
          seq: z.number().int().min(0),
          t: z.number(),
          method: z.string(),
          url: z.string(),
          userAgent: z.string().nullable(),
          status: z.number().int().nullable(),
          location: z.string().nullable(),
          contentType: z.string().nullable(),
          bytes: z.number().int().min(0).nullable(),
          endedAt: z.number().nullable(),
          error: z.string().nullable(),
        })
        .strict(),
    ),
    pages: z.array(
      z.object({ seq: z.number().int().min(0), body: z.string() }).strict(),
    ),
    /** Present on the last report: how the recorder's agent process ended. */
    ended: z
      .object({
        exitCode: z.number().int().nullable(),
        /** The process could not be started at all (`spawn claude ENOENT`). */
        error: z.string().nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type JourneyRecord = z.infer<typeof journeyRecordSchema>;
export type RecordedRequest = JourneyRecord['network'][number];
