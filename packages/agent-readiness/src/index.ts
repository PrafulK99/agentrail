export {
  LAYER_WEIGHTS,
  catalogById,
  checkCatalog,
  type CatalogEntry,
  type CatalogId,
} from './catalog.js';
export { families } from './families.js';
export type { CheckDefinition } from './domain/check.js';
export { evaluateFamily, scoreScan } from './domain/evaluation.js';
export { failedLookups, unansweredLookups } from './domain/lookups.js';
export { companyPackage } from './checks/lookups/outside-checks.js';
export { pagesFound } from './domain/resources.js';
export { METHOD, gradeOf, scoreOutcomes } from './domain/score.js';
export { summaryFacts, type SummaryFacts } from './domain/summary-facts.js';
export {
  decideSiteFacts,
  modelInput,
  questionsToAsk,
  siteEvidence,
  styleQuestionNeeded,
  type ModelAnswers,
  type QuestionAnswer,
  type SiteEvidence,
} from './domain/site-evidence.js';
export { clipUtf8, renderRemediation } from './remediation/render.js';
export { templatesFor } from './remediation/templates.js';
export { DetailSentenceError, detailSentence } from './remediation/details.js';
export { packageRemediation } from './remediation/package.js';
export {
  BODY_FROM,
  bodyFrom,
  captureBundleFromEvidence,
  evidenceLine,
  shareBodies,
} from './domain/evidence.js';

// What the probe (agentrail/packages/readiness-probe) reads to decide what to
// fetch: the same parsers the checks use, so both read a response the same way.
export {
  canonicalHttpUrl,
  canonicalResourceIdentity,
} from './domain/identity.js';
// Which addresses may be reached: the collector's fetches, and the API's
// refusal of a visitor's address before it is scanned. The policy lives in
// readiness contracts, where the simulation runner reads it too.
export {
  DESTINATION_POLICY_VERSION,
  classifyIpAddress,
} from '@agentrail/readiness-contracts';
export { parseDocument } from './checks/foundations/document-structure.js';
export { parseMarkdown } from './checks/foundations/markdown.js';
export { parseLinkFields, publicLinkUrl } from './checks/foundations/links.js';
export { parseRobots, robotsAllows } from './checks/foundations/robots.js';
export {
  COLLECTION_REASON,
  body,
  classifyResponseHeaders,
  isDigestOnly,
  isNotAPage,
  notReached,
  parseDispositionType,
  parseMediaType,
  readJson,
  readsAsDocument,
  successful,
  untypedMediaType,
  type ResponseBodyClassification,
  type UnreadBodyReason,
} from './checks/foundations/http.js';
export { parseSitemap } from './checks/foundations/sitemap.js';
export {
  boundedTree,
  document,
  metadata,
  metadataOperations,
  strings,
  wellKnown,
  type MetadataOperation,
} from './checks/api-auth/metadata.js';
export { graphqlIntrospectionBody } from './checks/api-auth/graphql.js';
export { inspectReferences } from './checks/api-auth/openapi.js';
export { parseApiCatalog } from './checks/api-auth/api-catalog.js';
export { parseAuthMd } from './checks/api-auth/auth-md.js';
export { parseMetadataChallenges } from './checks/api-auth/challenges.js';
export { ardDiscoveryEntries } from './checks/agent-interfaces/ard.js';
export {
  AGENT_SKILLS_SCHEMA,
  sampledSkillArtifact,
} from './checks/agent-interfaces/discovery-file-checks.js';
export {
  mcpCardValid,
  mcpResultReason,
  mcpResultValid,
  parameterSchema,
} from './checks/agent-interfaces/schema.js';
export {
  llmsMcpAddresses,
  mcpAddress,
  mcpListMethods,
} from './checks/agent-interfaces/mcp-runtime.js';
export { decodeJson, object } from './checks/discovery-commerce/common.js';
export { paymentChallenges } from './checks/discovery-commerce/mpp.js';
export { ucpReferences } from './checks/discovery-commerce/ucp.js';
export {
  AGENT_READ_ACCEPT,
  PAGE_ACCEPT,
  PERSON_AGENT,
  madeUpSegment,
} from './checks/site-reads.js';
export {
  ACP_PATHS,
  AUTH_HINT_PATHS,
  NLWEB_STREAM_ACCEPT,
  OAUTH_AUTHORIZE_PATHS,
  PROBE_ACCEPT,
  REGISTRATION_PATHS,
  VIEW_ACCEPT,
  agentAuthEndpoints,
  apiTargets,
  nlwebAskUrl,
  siteApiProbeUrl,
} from './checks/probes.js';
export { externalViews } from './checks/agent-interfaces/mcp-views.js';

// The MCP readiness checks, and the readers the API's connector submission
// check (hosted) scores a
// runner's inspection with.
export { mcpChecks } from './checks/agent-interfaces/mcp-checks.js';
export {
  mcpAuthChecks,
  namedResourceMetadata,
} from './checks/agent-interfaces/mcp-auth-checks.js';
export type { Check, CheckOutcome } from './domain/outcome.js';
