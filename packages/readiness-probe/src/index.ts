// The readiness probe: reads a site the way agents do (plain HTTP, the files
// and metadata agents read, the read-only probes, an MCP handshake, DNS-AID,
// and, when asked, a real Chrome) and records what it saw as observations the
// readiness engine scores. It never scores and never writes to a site.
//
// Who it says it is (`UserAgentPolicy`) and where it may go (`UrlPolicy`) are
// the caller's: by default it names itself honestly, and a local scan's URL
// policy is built from the address it was asked to scan.
export { collectSite, PROBE_COLLECTION_VERSION } from './collect.js';
export { collectAudit } from './audit.js';
export {
  CrawlSession,
  collectedPolicy,
  markdownCopy,
  type RenderPage,
} from './crawl.js';
export { CrawlScope } from './crawl-scope.js';
export {
  PAGE_ACCEPT,
  collectHttp,
  collectMetadataHttp,
  collectScopedHttp,
  type Admission,
  type BodyRead,
} from './http-client.js';
export { collectMetadata } from './protocols/graphql.js';
export { collectMcpMetadata } from './protocols/mcp.js';
export { decodeMcpResponse } from './protocols/mcp-wire.js';
export { collectMetadataGraph } from './protocols/metadata-graph.js';
export {
  DNS_TIMEOUT_MS,
  HTTP_TIMEOUT_MS,
  PAGE_LOAD_TIMEOUT_MS,
  createContext,
  errorReason,
  productionNetwork,
  stopReason,
  systemResolver,
  type CollectionContext,
  type MetadataInput,
  type Network,
} from './types.js';
export { guardedNetwork } from './network.js';
export {
  canonicalUrl,
  hostedUrlPolicy,
  localUrlPolicy,
  type UrlPolicy,
} from './url-policy.js';
export {
  AGENT_USER_AGENTS,
  BROWSER_USER_AGENT,
  HONEST_AGENT_NAME,
  PROBE_VERSION,
  SCAN_AGENT,
  SCAN_USER_AGENT,
  emulatedUserAgents,
  honestUserAgents,
  type AgentName,
  type UserAgentPolicy,
} from './user-agents.js';
export {
  browserReason,
  createRenderer,
  showsFile,
  type RenderDocument,
} from './browser/browser-collector.js';
export { browserProfile } from './browser/profile.js';
export { browserRequestPolicy } from './browser/request-policy.js';
export {
  BrowserUnavailableError,
  CaptureNotRecordedError,
  ChromeVersionError,
  DnsQueryTypeError,
  InvalidDnsPacketError,
  MetadataOperationError,
  NetworkRequiredError,
  ResolverConfigurationError,
  SiteFailureError,
  UnguardedConnectionError,
} from './errors.js';
