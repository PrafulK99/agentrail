import type { CatalogId } from '../catalog.js';
import type { Check } from '../domain/outcome.js';
import { a2aAgentCard } from './agent-interfaces/a2a-check.js';
import { discoveryFileChecks } from './agent-interfaces/discovery-file-checks.js';
import { mcpAuthChecks } from './agent-interfaces/mcp-auth-checks.js';
import { mcpChecks } from './agent-interfaces/mcp-checks.js';
import { mcpCardChecks } from './agent-interfaces/mcp-card.js';
import {
  mcpListingChecks,
  mcpToolChecks,
} from './agent-interfaces/mcp-tool-checks.js';
import { accessChecks } from './pages/access-checks.js';
import { axAddedChecks } from './pages/ax-checks.js';
import { webmcpRowChecks } from './agent-interfaces/webmcp-rows.js';
import { pagePositionChecks } from './pages/page-position-checks.js';
import {
  apiDescriptionAddedChecks,
  apiDescriptionChecks,
} from './api-auth/api-description-checks.js';
import { graphqlChecks } from './api-auth/graphql-checks.js';
import { papChecks } from './api-auth/pap-checks.js';
import { unpublishedChecks } from './unpublished.js';
import { markdownFileChecks } from './foundations/markdown-file-checks.js';
import { agentReadChecks } from './pages/agent-read-checks.js';
import { modelAnswerChecks } from './pages/model-answer-checks.js';
import {
  apiCatalogRfc9727,
  authMdExists,
  authMdStructure,
} from './api-auth/site-auth-checks.js';
import {
  acpSupport,
  agentWalletCheckout,
  mppSupport,
  ucpSupport,
  x402Support,
} from './discovery-commerce/payment-checks.js';
import { apiProbeChecks } from './api-auth/probe-checks.js';
import { mcpProbeChecks } from './agent-interfaces/mcp-probe-checks.js';
import {
  llmsTxtFormatting,
  robotsAgentUserPolicy,
  robotsAiPolicyQuality,
  sandboxEnvironment,
  sitemap,
} from './foundations/site-file-checks.js';
import {
  agentPluginsRepo,
  agentRulesRepo,
  agenticSearchSpecific,
  brandSearchAccuracy,
  chatgptAppListed,
  cliTool,
  mcpRegistryListed,
  npmSdkPackage,
  skillsShListed,
  skillsShQuality,
  wikipediaPresence,
} from './lookups/outside-checks.js';
import {
  axAccessibleNames,
  axDocumentStructure,
  contentNoJs,
  linkHeadersDiscovery,
  markdownLinkAlternate,
  metadataCompleteness,
  pageTokenBudget,
  redirectHygiene,
} from './pages/page-checks.js';
import {
  jsonLd,
  jsonLdEntityLinking,
  orgSchemaCompleteness,
} from './pages/structured-data-checks.js';

/**
 * Each catalogue check's code, by id; an id the catalogue lacks does not
 * compile. A check with no code yet ends couldn't-check, "not observed".
 */
export const checks: Partial<Record<CatalogId, Check>> = {
  'robots-ai-policy-quality': robotsAiPolicyQuality,
  'robots-agent-user-policy': robotsAgentUserPolicy,
  sitemap,
  'sandbox-environment': sandboxEnvironment,
  'llms-txt-formatting': llmsTxtFormatting,
  'content-no-js': contentNoJs,
  'metadata-completeness': metadataCompleteness,
  'redirect-hygiene': redirectHygiene,
  'page-token-budget': pageTokenBudget,
  'ax-document-structure': axDocumentStructure,
  'ax-accessible-names': axAccessibleNames,
  'link-headers-discovery': linkHeadersDiscovery,
  'markdown-link-alternate': markdownLinkAlternate,
  'json-ld': jsonLd,
  'json-ld-entity-linking': jsonLdEntityLinking,
  'org-schema-completeness': orgSchemaCompleteness,
  'a2a-agent-card': a2aAgentCard,
  'api-catalog-rfc9727': apiCatalogRfc9727,
  'auth-md-exists': authMdExists,
  'auth-md-structure': authMdStructure,
  'mpp-support': mppSupport,
  'x402-support': x402Support,
  'ucp-support': ucpSupport,
  'acp-support': acpSupport,
  'agent-wallet-checkout': agentWalletCheckout,
  ...markdownFileChecks,
  ...agentReadChecks,
  ...discoveryFileChecks,
  ...apiDescriptionChecks,
  ...mcpChecks,
  ...mcpToolChecks,
  ...webmcpRowChecks,
  ...pagePositionChecks,
  ...mcpListingChecks,
  ...accessChecks,
  ...axAddedChecks,
  ...apiDescriptionAddedChecks,
  ...mcpAuthChecks,
  ...graphqlChecks,
  ...papChecks,
  ...unpublishedChecks,
  ...modelAnswerChecks,
  // The read-only probes' checks; scoped-permissions here adds the
  // zero-auth pass to the description's own check.
  ...apiProbeChecks,
  ...mcpProbeChecks,
  // The per-server card check replaces the site-wide one discoveryFileChecks has.
  ...mcpCardChecks,
  'agentic-search-specific': agenticSearchSpecific,
  'brand-search-accuracy': brandSearchAccuracy,
  'wikipedia-presence': wikipediaPresence,
  'mcp-registry-listed': mcpRegistryListed,
  'npm-sdk-package': npmSdkPackage,
  'agent-rules-repo': agentRulesRepo,
  'agent-plugins-repo': agentPluginsRepo,
  'chatgpt-app-listed': chatgptAppListed,
  'skills-sh-listed': skillsShListed,
  'skills-sh-quality': skillsShQuality,
  'cli-tool': cliTool,
};
