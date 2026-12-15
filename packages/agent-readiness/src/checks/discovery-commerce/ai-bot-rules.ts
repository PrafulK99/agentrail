import type {
  CaptureBundle,
  Finding,
  Observation,
} from '@agentrail/readiness-contracts';
import { parseRobots, robotsAllows } from '../foundations/robots.js';
import { parseDocument } from '../foundations/document-structure.js';
import {
  assertion,
  body,
  fileReads,
  finding,
  successful,
  unavailable,
} from '../foundations/http.js';
import { mergeProtocolFindings } from '../../domain/protocol-aggregation.js';
import { verdict } from './common.js';
/**
 * Robots.txt tokens of AI bots, from each vendor's own crawler documentation
 * on the date in `version`. Training crawlers count: the check passes only
 * when every bot here may fetch the site root. Vendors without an official
 * token page, or without a separate AI token, are left out.
 */
export const aiBots = Object.freeze({
  version: 'agentrail-ai-bots-2026-10-03',
  tokens: [
    'GPTBot',
    'OAI-SearchBot',
    'ChatGPT-User',
    'ClaudeBot',
    'Claude-SearchBot',
    'Claude-User',
    'PerplexityBot',
    'Perplexity-User',
    'Google-Extended',
    'Google-Agent',
    'Applebot-Extended',
    'Meta-ExternalAgent',
    'Meta-ExternalFetcher',
    'Meta-WebIndexer',
    'CCBot',
    'Amazonbot',
    'Amzn-SearchBot',
    'Amzn-User',
    'MistralAI-Training',
    'MistralAI-Index',
    'MistralAI-User',
    'DuckAssistBot',
  ] as const,
});
export function inspectAiBotRules(o: Observation) {
  // No robots.txt leaves the site's AI-crawler policy unstated: a failure.
  if (o.state === 'missing')
    return [assertion('robots-txt', 'fail', 'robots.missing', [o])];
  // RFC 9309 reads a robots.txt the server calls unavailable (any 4xx, 401
  // and 403 included) as no rules at all: unstated too, named by its status.
  const status = o.response.status ?? 0;
  if (o.state === 'complete' && status >= 400 && status < 500)
    return [assertion('robots-txt', 'fail', `robots.http_${status}`, [o])];
  // A robots.txt the scan could not read leaves the policy unknown: blocked,
  // failed, or answered with something other than the file (a redirect that
  // could not be followed).
  if (unavailable(o)) return verdict(o, null);
  if (!successful(o)) return verdict(o, 'robots.http_failure');
  const text = body(o);
  const policy = parseRobots(text);
  if (parseDocument(text, o.finalUrl).html)
    return verdict(o, 'robots.invalid_document');
  if (!policy.complete) return verdict(o, 'robots.parser_limit');
  const base = verdict(o, null);
  if (base[0]?.outcome !== 'pass') return base;
  // One assertion per bot, so the finding names each bot that is refused.
  return aiBots.tokens.map((token) => {
    const allows = robotsAllows(policy, token, '/');
    return allows === null
      ? assertion(token, 'unverified', 'robots.ai_bot.unknown', [o])
      : assertion(
          token,
          allows ? 'pass' : 'fail',
          allows ? 'robots.ai_bot.allowed' : 'robots.ai_bot.refused',
          [o],
        );
  });
}
export function evaluateAiBotRules(bundle: CaptureBundle): Finding[] {
  return mergeProtocolFindings(
    // Each robots.txt judged on the read made as an agent (`fileReads`),
    // never the crawl's page read of the same address, which a site can
    // answer differently. Selected by the requested URL: robots.txt may
    // redirect.
    fileReads(bundle)
      .filter((o) => new URL(o.requestedUrl).pathname === '/robots.txt')
      .map((o) =>
        finding(
          'protocol.ai-bot-rules',
          o.resourceId,
          o.surfaceIds,
          inspectAiBotRules(o),
        ),
      ),
  );
}
