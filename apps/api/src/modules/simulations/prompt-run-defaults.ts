/**
 * What a prompt runs with when nobody has chosen otherwise, stated once.
 *
 * A new prompt or evaluation -- written by an Admin or by Setup -- links these
 * agent/models. They are named by the catalogue's strings rather than by row
 * ids, because the catalogue is operator data filled by a command, and its ids
 * differ between environments. The repository a new evaluation starts from is
 * the starter the `starter-repositories` command marks as the default.
 *
 * The migration that introduced them wrote the same values into the rows that
 * already existed; that copy is history and does not follow this one.
 */

export const DEFAULT_AGENT_MODELS = [
  { agent: 'claude-code', model: 'claude-sonnet-5-5' },
  { agent: 'codex', model: 'gpt-6.1-sol' },
] as const;
