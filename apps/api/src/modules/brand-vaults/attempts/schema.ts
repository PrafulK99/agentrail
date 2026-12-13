import { z } from 'zod';

/** The attempt the route's path names; the token must name the same one. */
export const attemptParamsSchema = z.object({ attemptId: z.uuid() }).strict();

/** A record file's path: the part after `…/record/`. */
export const attemptRecordParamsSchema = z
  .object({ attemptId: z.uuid(), '*': z.string().min(1) })
  .strict();

/** The headers a record file is sent with. */
export const attemptRecordHeadersSchema = z.object({
  'x-argus-sha256': z.string().regex(/^[0-9a-f]{64}$/u),
  'content-length': z.coerce.bigint().nonnegative(),
  'content-type': z.string().min(1).default('application/octet-stream'),
});

/** A file or a report taken: the recorder reads only the status. */
export const attemptStoredResponseSchema = z
  .object({ stored: z.literal(true) })
  .strict();
