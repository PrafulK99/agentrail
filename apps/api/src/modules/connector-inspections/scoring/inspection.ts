import { createHash } from 'node:crypto';

import { object } from '@agentrail/agent-readiness';
import type {
  PluginPlatform,
  SimulationInspectionReport,
} from '@agentrail/contracts';

type Json = Record<string, unknown>;

/**
 * What a submission check is scored from: what the runner read, raw, and what
 * the API asked it to read. Nothing here was interpreted on the runner.
 */
export interface ConnectorInspectionInput {
  readonly platform: PluginPlatform;
  readonly serverUrl: string;
  /** How the runner signed in. */
  readonly credential: 'none' | 'api_key' | 'login';
  readonly report: Pick<
    SimulationInspectionReport,
    'outcome' | 'challenge' | 'metadata' | 'registration' | 'mcp' | 'pages'
  >;
  /** The public pages asked for, by what each is; null when none is known. */
  readonly pages: ConnectorPages;
  readonly capturedAt: string;
}

export interface ConnectorPages {
  readonly website: string | null;
  readonly support: string | null;
  readonly privacy: string | null;
  readonly terms: string | null;
}

/**
 * Where ChatGPT looks for the app's domain verification token: on the MCP
 * server's own host.
 */
export function domainVerificationUrl(serverUrl: string): string {
  return new URL('/.well-known/openai-apps-challenge', serverUrl).toString();
}

/** Each list a server offers, by the capability that offers it. */
const LIST_CAPABILITY = {
  'tools/list': 'tools',
  'resources/list': 'resources',
  'prompts/list': 'prompts',
} as const;

export type ListMethod = keyof typeof LIST_CAPABILITY;

/**
 * The lists the server offers that the runner did not read to the end. The
 * runner reports a list whole, every page in one answer, or not at all (a
 * page it could not read, or more pages than its limit), so an unread list
 * has no answer; a last answer that still names a next cursor is a list a
 * runner reported page by page before it did that. Read from the report as
 * it is: the runner reports what it read and the rules judge only a
 * finished list.
 */
export function unfinishedLists(
  mcp: ConnectorInspectionInput['report']['mcp'],
): ListMethod[] {
  if (mcp === null) return [];
  const capabilities = mcp.find((r) => r.method === 'initialize')?.result
    .capabilities;
  if (!object(capabilities)) return [];
  return (Object.keys(LIST_CAPABILITY) as ListMethod[]).filter((method) => {
    if (!Object.hasOwn(capabilities, LIST_CAPABILITY[method])) return false;
    const last = mcp.filter((r) => r.method === method).at(-1);
    return !last || typeof last.result.nextCursor === 'string';
  });
}

/** Every tool the server listed, across every page of `tools/list`. */
export function inspectedTools(
  mcp: ConnectorInspectionInput['report']['mcp'],
): Json[] {
  return (mcp ?? [])
    .filter((r) => r.method === 'tools/list')
    .flatMap((r): unknown[] =>
      Array.isArray(r.result.tools) ? r.result.tools : [],
    )
    .filter(object);
}

/** One tool as it was listed, kept so a later check can tell what changed. */
export interface ToolSnapshot {
  readonly name: string;
  readonly title: string | null;
  readonly description: string | null;
  readonly annotations: Json | null;
  /**
   * SHA-256 of the input schema's JSON with every object's keys sorted, so
   * a server sending the same schema in another key order is no change.
   */
  readonly inputSchemaSha256: string | null;
}

/** A value as JSON with every object's keys sorted; arrays keep their order. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    object(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item,
  );
}

/**
 * The tools as listed, or null when no session was read or its tools list
 * was not read to the end: part of a list is not a snapshot to compare with.
 */
export function toolSnapshots(
  mcp: ConnectorInspectionInput['report']['mcp'],
): ToolSnapshot[] | null {
  if (mcp === null || unfinishedLists(mcp).includes('tools/list')) return null;
  return inspectedTools(mcp).map((tool) => ({
    name: typeof tool.name === 'string' ? tool.name : '',
    title: toolTitle(tool),
    description: typeof tool.description === 'string' ? tool.description : null,
    annotations: object(tool.annotations) ? tool.annotations : null,
    inputSchemaSha256:
      tool.inputSchema === undefined
        ? null
        : createHash('sha256')
            .update(canonicalJson(tool.inputSchema))
            .digest('hex'),
  }));
}

/** A tool's display title: its own `title`, or the one in its annotations. */
export function toolTitle(tool: Json): string | null {
  if (typeof tool.title === 'string' && tool.title.trim() !== '')
    return tool.title;
  const annotations = object(tool.annotations) ? tool.annotations : {};
  return typeof annotations.title === 'string' &&
    annotations.title.trim() !== ''
    ? annotations.title
    : null;
}
