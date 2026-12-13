import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  AGENT_READINESS_OBSERVATION_STATES,
  type ReadinessDetails,
} from '@agentrail/readiness-contracts';

import { METHOD } from '../../src/domain/score.js';
import {
  DETAIL_SENTENCES,
  detailSentence,
} from '../../src/remediation/details.js';

/** Every reason code the fixtures record, walking the fixture tree. */
function capturedReasons(directory: URL): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory())
      return capturedReasons(new URL(`${entry.name}/`, directory));
    if (!entry.name.endsWith('.json')) return [];
    const text = readFileSync(new URL(entry.name, directory), 'utf8');
    return [...text.matchAll(/"reasonCode": *"([^"]+)"/g)].map((m) => m[1]!);
  });
}

/**
 * The causes a check or the engine records as a code: what `unavailable()`,
 * `entryRefusal()` and the robots.txt reads write, every status agents can be
 * turned away with, every observation state, a code of each collector family
 * the list does not name, the codes only real-site captures have recorded
 * (those captures are kept outside this package), and every code the
 * fixtures record.
 */
const CODE_CAUSES = [
  ...new Set([
    'collection.not_observed',
    'collection.access_blocked',
    'collection.server_error',
    'collection.deadline_exhausted',
    'collection.cancelled',
    'collection.network_error',
    'collection.robots_unreachable',
    'collection.robots_match_exhausted',
    'collection.reference_expansion_exhausted',
    'collection.no_resolver',
    'destination.robots_disallowed',
    'destination.out_of_scope',
    'destination.blocked',
    'destination.invalid_url',
    'http.timeout',
    'http.connection_reset',
    'http.connection_refused',
    'http.connection_unreachable',
    'http.name_not_found',
    'http.tls_error',
    'http.redirect_loop',
    'http.invalid_redirect',
    'http.metadata_post_redirect',
    'dns.timeout',
    'dns.invalid_packet',
    'dns.response_error',
    'robots.http_failure',
    'robots.parser_limit',
    'mcp.invalid_envelope',
    'metadata.invalid_operation',
    'browser.page_crashed',
    'browser.frame_unsupported',
    'browser.method_blocked',
    'browser.observation_incomplete',
    'mcp.http_unverified',
    'mcp.public_auth_challenge',
    'mcp.unsupported_redirect',
    ...[401, 403, 429, 500, 502, 503, 504].map((s) => `access.http_${s}`),
    ...AGENT_READINESS_OBSERVATION_STATES.filter((s) => s !== 'complete'),
    ...capturedReasons(new URL('../fixtures/', import.meta.url)),
  ]),
];

/** Every detail a sentence asks for is "1", except the cause. */
const detailsWith = (cause: string): ReadinessDetails =>
  new Proxy({}, { get: (_, key) => (key === 'cause' ? cause : '1') });

/** The sentences built from a cause: two causes read differently in them. */
const causeSentences = Object.keys(DETAIL_SENTENCES).filter(
  (reason) =>
    detailSentence(reason, detailsWith('a'), METHOD) !==
    detailSentence(reason, detailsWith('b'), METHOD),
);

// Fails if someone records a cause as a code without giving it words, or
// lets a sentence show the cause as it was recorded.
it.each(causeSentences.flatMap((r) => CODE_CAUSES.map((c) => [r, c])))(
  '%s words the cause %s',
  (reason, cause) => {
    // robots.txt is the file's name, which site owners know.
    const sentence = detailSentence(
      reason,
      detailsWith(cause),
      METHOD,
    ).replaceAll('robots.txt', 'robots file');
    expect(sentence).not.toMatch(/\b[a-z_]+\.[a-z0-9_]+\b/);
    expect(sentence).not.toMatch(/\b[A-Z][A-Z0-9_]{3,}\b/);
  },
);

/**
 * Every reason a method-2 result may hold, with the details method 2's own
 * sentence could not be worded without: what such a result is sure to have.
 * Method 2 scores no more scans, so this list does not change.
 */
const METHOD_2_DETAILS = Object.entries(
  JSON.parse(
    readFileSync(
      new URL('./method-2-detail-keys.json', import.meta.url),
      'utf8',
    ),
  ) as Record<string, string[]>,
);

// Fails if someone makes a sentence need a detail method-2 results never
// recorded, or drops a reason they hold, without giving method 2 its own
// words: every stored method-2 scan holding that reason stops loading (scan
// 01a1dd9e…'s function_calling.compatible had no typed).
it.each(METHOD_2_DETAILS)(
  'words a method-2 %s from the details it recorded',
  (reason, keys) => {
    // Each detail a value of its own, so the sentence can be seen to show it;
    // a cause shows as words, not as the code recorded.
    const value = (key: string) => `D${String(keys.indexOf(key))}`;
    const details = Object.fromEntries(
      keys.map((key) => [
        key,
        key === 'cause' ? 'collection.not_observed' : value(key),
      ]),
    );
    const sentence = detailSentence(reason, details, 2);
    for (const key of keys)
      expect(sentence).toContain(
        key === 'cause' ? 'the scan did not reach it' : value(key),
      );
  },
);
