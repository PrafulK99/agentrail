import { createHash } from 'node:crypto';

/**
 * The longest tool, resource or prompt name kept as it is, in characters
 * (code points, as PostgreSQL's `char_length` counts them): the migration's
 * check on `connector_tool_days.name` and the contract's limit, and the most
 * of a name (a CLI's route included) an `agent_tool_calls` row keeps.
 */
export const TOOL_NAME_LIMIT = 256;

/**
 * The name a call is counted under. Ingest accepts a span name of up to
 * 4,096 characters, and a path of any length, so a server can register a
 * longer name than is kept; one of those is cut to fit and labelled with its
 * length and the start of its SHA-256, so two long names that share a
 * beginning stay apart and no insert fails on a name it was sent.
 */
export function storedToolName(name: string): string {
  const characters = Array.from(name);
  if (characters.length <= TOOL_NAME_LIMIT) return name;
  const digest = createHash('sha256').update(name).digest('hex').slice(0, 12);
  const label = `… (${String(characters.length)} characters, ${digest})`;
  return (
    characters.slice(0, TOOL_NAME_LIMIT - Array.from(label).length).join('') +
    label
  );
}
