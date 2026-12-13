/**
 * A setting the process needs is missing or invalid. It is raised while the
 * process starts, before any request, so it is never an answer to a client
 * and carries no status. Its message names only the offending setting.
 */
export class ConfigurationError extends Error {
  override readonly name = 'ConfigurationError';
}
