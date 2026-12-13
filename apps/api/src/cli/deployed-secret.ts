import { readFileSync } from 'node:fs';

import { z } from 'zod';

/**
 * Reads a deployed environment's API secret, the JSON object Secrets Manager
 * holds, from stdin. The deploy pipes it there, so it is never an argument
 * or a log line.
 */
export function readDeployedSecret(): Record<string, string> {
  try {
    return z
      .record(z.string(), z.string())
      .parse(JSON.parse(readFileSync(0, 'utf8')));
  } catch (error) {
    // V8's JSON error quotes the text around the fault, which is the secret,
    // so it is never attached: Node prints a cause with the error.
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      // eslint-disable-next-line preserve-caught-error -- the cause quotes the secret
      throw new Error('The API secret is not a JSON object of strings');
    }
    throw error;
  }
}
