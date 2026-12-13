import { readFileSync } from 'node:fs';

import { z } from 'zod';

/**
 * Two MCP requests as their clients' HTTP libraries wrote them, and the span
 * attributes a server SDK sends for each (test/fixtures/mcp-request-facts):
 * the shared expected output every SDK replays them against.
 */
const requestFactsSchema = z
  .object({
    source: z.string(),
    requests: z.array(
      z
        .object({
          name: z.string(),
          harness: z.enum(['Claude Code', 'Codex']),
          method: z.string(),
          url: z.url(),
          headers: z.array(z.tuple([z.string(), z.string()])),
          body: z.record(z.string(), z.unknown()),
          attributes: z.record(z.string(), z.string()),
        })
        .strict(),
    ),
  })
  .strict();

export const MCP_REQUEST_FACTS = requestFactsSchema.parse(
  JSON.parse(
    readFileSync(
      new URL('../fixtures/mcp-request-facts/requests.json', import.meta.url),
      'utf8',
    ),
  ),
);
