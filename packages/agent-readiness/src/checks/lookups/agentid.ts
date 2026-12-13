import type {
  CaptureBundle,
  Finding,
  ReadinessLookups,
} from '@agentrail/readiness-contracts';

import type { CheckDefinition } from '../../domain/check.js';
import { assertion, finding } from '../foundations/http.js';

/**
 * Whether agents can sign in with AgentID, AgentMail's OpenID Connect sign-in
 * for AI agents: AgentID's directory lists the apps that accept it, so a
 * listing on the company's domain (the lookup keeps only those), not marked
 * coming soon, passes. One listed only as coming soon does not accept it yet.
 *
 * Read from the directory alone. The button an app shows is drawn by
 * JavaScript on most of the listed sites: of ten read on 2026-10-16, none
 * showed it without JavaScript on the homepage, `/register` or `/signup`,
 * the pages a scan reads, so a scan's pages cannot tell either way.
 */
function evaluateAgentid(
  bundle: CaptureBundle,
  lookups: ReadinessLookups,
): Finding[] {
  const website = bundle.surfaces.find((s) => s.kind === 'website');
  if (!website) return [];
  const surfaceIds = bundle.surfaces
    .filter((s) => s.kind === 'website')
    .map((s) => s.id);
  const judged = (outcome: 'pass' | 'fail' | 'unverified', reason: string) =>
    finding('protocol.agentid', website.url, surfaceIds, [
      assertion('directory-listing', outcome, reason),
    ]);
  const directory = lookups.sources['agentid-directory'];
  if (directory.status !== 'answered')
    return [judged('unverified', 'agentid.directory_unavailable')];
  // The company's own listings: the lookup keeps no other.
  const listed = directory.answer.apps;
  if (listed.some((app) => !app.comingSoon))
    return [judged('pass', 'agentid.listed')];
  return [
    judged(
      'fail',
      listed.length ? 'agentid.coming_soon' : 'agentid.not_listed',
    ),
  ];
}

export const agentidDefinition: CheckDefinition = {
  id: 'protocol.agentid',
  name: 'Sign in with AgentID',
  version: '1.0.0',
  family: 'agentid',
  maturity: 'experimental',
  supportedVersions: ['agentid-directory-2026-10-16'],
  mergesRepeats: false,
  parts: ['directory-listing'],
  evaluate: evaluateAgentid,
};
