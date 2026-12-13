import type { Admission } from '../http-client.js';
import { SiteFailureError } from '../errors.js';
import { canonicalUrl, type UrlPolicy } from '../url-policy.js';
export interface BrowserRequest {
  requestId: string;
  redirectedRequestId?: string;
  frameId: string;
  resourceType: string;
  request: { url: string; method: string; headers: Record<string, string> };
}
// The protocol exposes every hop, unlike Playwright context.route's automatic
// redirect continuation. State is local to one document variant.
export function browserRequestPolicy(
  initialUrl: string,
  mainFrameId: string,
  admitDocument: Admission,
  urlPolicy: UrlPolicy,
) {
  const hops = new Map<string, URL>();
  let navigated = false;
  return async (event: BrowserRequest): Promise<string | null> => {
    // A denied preflight can suppress an otherwise permitted public GET's DOM/tools.
    if (event.request.method === 'OPTIONS')
      return 'browser.preflight_unsupported';
    if (event.request.method !== 'GET') return 'browser.method_blocked';
    let url: URL;
    try {
      url = canonicalUrl(event.request.url, urlPolicy);
    } catch (error) {
      // canonicalUrl names what it refuses (an internal address, a port,
      // credentials); a URL Chrome sent that does not parse is invalid.
      if (error instanceof SiteFailureError) return error.reason;
      if (error instanceof TypeError) return 'destination.invalid_url';
      throw error;
    }
    if (event.frameId !== mainFrameId) return 'browser.frame_unsupported';
    const previous = event.redirectedRequestId;
    const prior = previous ? hops.get(previous) : undefined;
    hops.set(event.requestId, url);
    if (event.resourceType === 'Document') {
      if (!previous) {
        if (navigated || url.href !== initialUrl)
          return 'browser.navigation_blocked';
        navigated = true;
      }
      const denied = await admitDocument(url, prior ?? null);
      if (denied) return denied;
    }
    if (
      ![
        'Document',
        'Script',
        'Stylesheet',
        'Image',
        'Font',
        'Fetch',
        'XHR',
        'Other',
      ].includes(event.resourceType)
    )
      return 'browser.resource_unsupported';
    return null;
  };
}
