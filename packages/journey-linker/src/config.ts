import {
  CLOCK_SOURCES,
  RULE_NAMES,
  type ClockSource,
  type LinkageConfig,
  type RuleName,
} from '@agentrail/capture-schema';

const DAY_MS = 24 * 60 * 60_000;

/**
 * How long a session with no idle timeout of its own (a consent's, an MCP
 * server's, a CLI's) may sit idle and still be one piece of work: a browser
 * session's own timeout.
 */
export const CONSENT_IDLE_MS = 30 * 60_000;

/**
 * The bounds the journey linker checks, stored on every run it makes.
 * Every rule here is a proof on an explicit key, so none is given a
 * false-positive rate, no clock is corrected, and no address-only layer runs.
 */
export const DEFAULT_LINKAGE_CONFIG: LinkageConfig = {
  trace: { maxSteps: 10_000, maxDurationMs: DAY_MS },
  marker: { maxJourneyGapMs: DAY_MS },
  clockSkewMs: Object.fromEntries(
    CLOCK_SOURCES.map((source) => [source, 0]),
  ) as Record<ClockSource, number>,
  falsePositiveRate: Object.fromEntries(
    RULE_NAMES.map((rule) => [rule, 0]),
  ) as Record<RuleName, number>,
  stream: null,
};
