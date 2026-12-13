import { SIMULATION_GATEWAY_EXECUTION_HEADER } from '@agentrail/simulation-tokens';
import { z } from 'zod';

/**
 * An attempt that does not exist is an answer, as it is to the usage report:
 * the gateway passes it on to the image, which stops asking.
 */
export const unknownExecutionSchema = z
  .object({ kind: z.literal('unknown_execution') })
  .strict();

/**
 * Which execution is asking: the gateway's own header, set from the run token
 * it verified and believed only under its stamp. Never the body's, which is
 * the container's words passed on unchanged.
 */
export const personaHeadersSchema = z
  .object({ [SIMULATION_GATEWAY_EXECUTION_HEADER]: z.uuid() })
  .passthrough();
