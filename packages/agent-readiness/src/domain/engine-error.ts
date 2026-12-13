/**
 * The engine was handed evidence or code that breaks one of its own rules --
 * a finding naming evidence that does not exist, a scan with no address. Our
 * bug, never the site's: the scan ends failed with these words.
 */
export class EngineInvariantError extends Error {
  override readonly name = 'EngineInvariantError';
}
