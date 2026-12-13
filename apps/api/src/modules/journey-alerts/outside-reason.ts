import type {
  JourneyAlertOutsideBreakdown,
  JourneyAlertOutsideReasonCategory,
  JourneyAlertOutsideRequest,
} from '@agentrail/contracts';

const TOP_REQUEST_LIMIT = 8;

const DISCOVERY_DESCRIPTIONS: readonly {
  readonly test: (path: string) => boolean;
  readonly explanation: string;
}[] = [
  {
    test: (path) =>
      path.includes('/.well-known/mcp') || path.includes('/mcp.json'),
    explanation:
      'Agent probed for an MCP server discovery card (`/.well-known/mcp…`) that this host does not publish.',
  },
  {
    test: (path) =>
      path.includes('/.well-known/oauth-') ||
      path.includes('/.well-known/openid-configuration'),
    explanation:
      'Agent probed for OAuth/OIDC authorization metadata (`/.well-known/oauth…`) before authenticating, and the host does not serve it.',
  },
  {
    test: (path) =>
      path.includes('/.well-known/ai-') ||
      path.includes('/.well-known/api-catalog') ||
      path === '/ai-plugin.json' ||
      path === '/agents.json',
    explanation:
      'Agent probed for an AI/API service catalog file (`/.well-known/…`) that this host does not publish.',
  },
  {
    test: (path) => path === '/llms.txt' || path === '/llms-full.txt',
    explanation:
      'Agent requested `/llms.txt` to read machine-readable site instructions, which this host does not publish.',
  },
  {
    test: (path) => path === '/sitemap.xml' || path === '/robots.txt',
    explanation:
      'Agent requested a standard crawl/index file (`/sitemap.xml` or `/robots.txt`) that returned 404.',
  },
  {
    test: (path) =>
      path === '/openapi.json' ||
      path === '/swagger.json' ||
      path === '/auth.md' ||
      path.startsWith('/.well-known/'),
    explanation:
      'Agent probed for a standard discovery or specification document that this host does not serve.',
  },
];

function pathFromRequest(request: string): string {
  const space = request.indexOf(' ');
  const raw = space === -1 ? request : request.slice(space + 1);
  const query = raw.indexOf('?');
  return (query === -1 ? raw : raw.slice(0, query)).toLowerCase();
}

function isApiHostOrPath(host: string, path: string): boolean {
  const lowerHost = host.toLowerCase();
  return (
    lowerHost.startsWith('api.') ||
    lowerHost.includes('.api.') ||
    path.startsWith('/v1/') ||
    path.startsWith('/v2/') ||
    path.startsWith('/api/') ||
    path === '/graphql'
  );
}

/** Deterministic classification of one failed outside request template. */
export function classifyOutsideRequest(
  host: string,
  answer: string,
  request: string,
): {
  readonly category: JourneyAlertOutsideReasonCategory;
  readonly explanation: string;
} {
  const path = pathFromRequest(request);
  if (answer === '404') {
    for (const rule of DISCOVERY_DESCRIPTIONS) {
      if (rule.test(path))
        return {
          category: 'discovery_file_missing',
          explanation: rule.explanation,
        };
    }
    if (isApiHostOrPath(host, path)) {
      return {
        category: 'missing_api_endpoint',
        explanation:
          'Agent called an API route that does not exist — usually an undocumented, renamed, or guessed endpoint.',
      };
    }
    return {
      category: 'missing_web_page',
      explanation:
        'Agent requested a page or document that returned 404 — a broken link, moved page, or hallucinated URL.',
    };
  }
  if (answer === '403') {
    return {
      category: 'auth_or_permission_denied',
      explanation:
        'The host refused the request with 403 Forbidden — missing permissions, invalid scope, or a WAF/bot rule.',
    };
  }
  if (answer === '409') {
    return {
      category: 'state_conflict',
      explanation:
        'The host rejected the request with 409 Conflict — duplicate resource, stale state, or concurrent mutation.',
    };
  }
  if (answer === '400' || answer === '422') {
    return {
      category: 'invalid_request',
      explanation: `The host rejected the request with HTTP ${answer} — malformed parameters or validation failure.`,
    };
  }
  if (answer === '429') {
    return {
      category: 'rate_limited',
      explanation: 'The host throttled the agent with 429 Too Many Requests.',
    };
  }
  if (/^5\d\d$/.test(answer)) {
    return {
      category: 'server_error',
      explanation: `The host failed with HTTP ${answer} while handling the agent's request.`,
    };
  }
  if (answer === 'mcp_tool_error' || answer === 'jsonrpc_error') {
    return {
      category: 'mcp_error',
      explanation:
        answer === 'jsonrpc_error'
          ? 'The MCP server returned a JSON-RPC protocol error.'
          : 'The MCP server returned a tool execution error.',
    };
  }
  return {
    category: 'other_error',
    explanation: `The host answered ${answer} on this request.`,
  };
}

function summaryFor(
  category: JourneyAlertOutsideReasonCategory,
  host: string,
  answer: string,
): string {
  switch (category) {
    case 'discovery_file_missing':
      return `Agents probed ${host} for standard agent, MCP, or OAuth discovery files that are not published yet.`;
    case 'missing_api_endpoint':
      return `Agents called API endpoints on ${host} that returned 404 — likely guessed, outdated, or undocumented routes.`;
    case 'missing_web_page':
      return `Agents requested pages or documents on ${host} that returned 404 — broken links, moved pages, or guessed URLs.`;
    case 'auth_or_permission_denied':
      return `${host} refused agent requests with 403 Forbidden (permissions, scope, or WAF/bot blocking).`;
    case 'state_conflict':
      return `${host} returned 409 Conflict — agents retried or submitted conflicting state.`;
    case 'invalid_request':
      return `${host} rejected agent requests with HTTP ${answer} (invalid parameters or payload).`;
    case 'rate_limited':
      return `${host} rate-limited agents with 429 Too Many Requests.`;
    case 'server_error':
      return `${host} returned HTTP ${answer} server errors on agent requests.`;
    case 'mcp_error':
      return `${host} returned MCP ${answer === 'jsonrpc_error' ? 'JSON-RPC' : 'tool'} errors.`;
    case 'other_error':
      return `${host} returned ${answer} on agent requests outside known jobs.`;
  }
}

/**
 * Groups sampled failed request templates for an outside stop, ordered by
 * frequency, and attaches a deterministic plain-English explanation of why
 * agents hit them.
 */
export function buildOutsideBreakdown(
  host: string,
  answer: string,
  requests: readonly (string | null)[],
): JourneyAlertOutsideBreakdown {
  const counts = new Map<string, number>();
  for (const request of requests) {
    if (request === null || request.length === 0) continue;
    counts.set(request, (counts.get(request) ?? 0) + 1);
  }
  const topRequests: JourneyAlertOutsideRequest[] = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_REQUEST_LIMIT)
    .map(([request, count]) => ({
      request,
      count,
      ...classifyOutsideRequest(host, answer, request),
    }));

  const categoryCounts = new Map<JourneyAlertOutsideReasonCategory, number>();
  for (const item of topRequests) {
    categoryCounts.set(
      item.category,
      (categoryCounts.get(item.category) ?? 0) + item.count,
    );
  }
  const primaryCategory =
    [...categoryCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ??
    classifyOutsideRequest(host, answer, '').category;

  return {
    primaryCategory,
    summary: summaryFor(primaryCategory, host, answer),
    sampledJourneys: requests.length,
    topRequests,
  };
}
