/**
 * The Chrome a scan reads pages in: Chrome for Testing at this version. Where
 * its executable is installed is the caller's (`createRenderer`).
 */
export const browserProfile = Object.freeze({
  id: 'agentrail-cft-153.0.8010.36-linux64-v1' as const,
  version: '153.0.8010.36',
  representation: 'agentrail-browser-direct-v1' as const,
  /** How long a page settles after DOMContentLoaded before it is read. */
  readinessMs: 250,
});
