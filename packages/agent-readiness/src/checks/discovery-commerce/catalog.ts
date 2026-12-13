import lock from '../../specifications/lock.json' with { type: 'json' };
import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';
import type { CheckDefinition } from '../../domain/check.js';
import { metadata, document, object } from '../api-auth/metadata.js';
import {
  finding,
  assertion,
  notReached,
  unavailable,
} from '../foundations/http.js';
import { inspectX402 } from './x402.js';
import { inspectMpp, inspectMppDiscovery } from './mpp.js';
import { inspectUcp } from './ucp.js';
import { inspectAcp } from './acp.js';
import { inspectWebBotAuth } from './web-bot-auth.js';
import { inspectDnsAid } from './dns-aid.js';
import { inspectContentSignals } from './content-signals.js';
import { aiBots, evaluateAiBotRules } from './ai-bot-rules.js';
const families: readonly [
  string,
  string,
  string,
  (o: Observation, b: CaptureBundle) => ReturnType<typeof inspectX402>,
][] = [
  ['x402', 'x402', 'x402-v2-public-challenge', inspectX402],
  ['mpp', 'MPP', 'httpauth-payment-01+payment-discovery-01', inspectMpp],
  ['ucp', 'UCP', '2026-08-25', inspectUcp],
  ['acp', 'ACP', '2026-01-30', inspectAcp],
  [
    'web-bot-auth',
    'Web Bot Auth',
    'draft-ietf-webbotauth-httpsig-protocol-00',
    inspectWebBotAuth,
  ],
  ['dns-aid', 'DNS-AID', 'draft-mozleywilliams-dnsop-dnsaid-02', inspectDnsAid],
  [
    'content-signals',
    'Content Signals',
    'cloudflare-content-signals-2026-09-11',
    inspectContentSignals,
  ],
];
function selected(family: string, o: Observation): boolean {
  const operation = metadata(o)?.operation;
  if (family === 'dns-aid')
    return (
      o.kind === 'dns' &&
      (o.payload.queryName.includes('._agents.') ||
        o.payload.queryTypes.some((t) => [64, 65].includes(t)))
    );
  if (family === 'ucp') return operation === 'commerce.ucp';
  if (family === 'acp') {
    if (operation === 'commerce.acp') return true;
    if (operation !== 'api.description') return false;
    const parsed = document(o, true);
    return (
      !parsed.reason &&
      object(parsed.value) &&
      object(parsed.value.paths) &&
      Object.hasOwn(parsed.value.paths, '/checkout_sessions')
    );
  }
  if (family === 'web-bot-auth') return operation === 'bot.directory';
  return (
    !notReached(o) &&
    (o.kind === 'http' || (family === 'mpp' && operation === 'api.description'))
  );
}
export const discoveryCommerceDefinitions: readonly CheckDefinition[] =
  families.map(([family, name, version, inspect]) => ({
    id: 'protocol.' + family,
    name,
    version: '1.0.0',
    family,
    maturity: 'experimental',
    supportedVersions:
      family === 'x402'
        ? [
            version,
            'agentrail-x402-extension-subset-v1',
            ...lock
              .filter((s) => s.family === family)
              .map((s) => s.specVersion + '+sha256:' + s.sha256),
          ]
        : [
            version,
            ...lock
              .filter((s) => s.family === family)
              .map((s) => s.specVersion + '+sha256:' + s.sha256),
          ],
    mergesRepeats: true,
    parts: null,
    evaluate: (b) => {
      const items = b.observations.filter((o) => selected(family, o));
      return items.length
        ? items.map((o) =>
            finding(
              'protocol.' + family,
              o.resourceId,
              o.surfaceIds,
              family === 'mpp' && metadata(o)?.operation === 'api.description'
                ? inspectMppDiscovery(o)
                : inspect(o, b),
            ),
          )
        : [
            finding(
              'protocol.' + family,
              'protocol:' + family,
              b.surfaces.map((s) => s.id),
              [
                assertion(
                  'public-metadata',
                  family !== 'dns-aid' &&
                    b.observations.some(
                      (o) =>
                        o.kind === 'http' &&
                        !unavailable(o) &&
                        o.response.headers.some(
                          (h) =>
                            h.name === 'x-agentrail-metadata-coverage' &&
                            h.value === 'complete',
                        ),
                    )
                    ? 'not_applicable'
                    : 'unverified',
                  'public_metadata.not_observed',
                ),
              ],
            ),
          ];
    },
  }));
export const aiBotRulesDefinition: CheckDefinition = {
  id: 'protocol.ai-bot-rules',
  name: 'AI-crawler rules',
  version: '2.0.2',
  family: 'ai-bot-rules',
  maturity: 'experimental',
  supportedVersions: ['RFC9309', aiBots.version],
  mergesRepeats: false,
  parts: null,
  evaluate: evaluateAiBotRules,
};
