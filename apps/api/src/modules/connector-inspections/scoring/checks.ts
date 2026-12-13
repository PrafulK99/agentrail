import { object } from '@agentrail/agent-readiness';
import type { ConnectorCheckState } from '@agentrail/contracts';

import {
  domainVerificationUrl,
  inspectedTools,
  toolTitle,
  unfinishedLists,
  type ConnectorInspectionInput,
} from './inspection.js';
import { REQUIRED_PAGES } from './rules.js';

/**
 * The submission rules the readiness checks have no counterpart for. Each is
 * a fixed rule over what the runner read: no model reads a tool.
 */

type Json = Record<string, unknown>;

export interface Verdict {
  readonly state: ConnectorCheckState;
  readonly detail: string;
  /** In place of the rule's own fix, when this verdict needs another. */
  readonly fix?: string;
}

/** Tool names longer than this fail Claude's review. */
export const TOOL_NAME_LIMIT = 64;

/** Names that say only that a tool sends a request. */
const GENERIC_TOOL_NAMES = new Set([
  'api_request',
  'call_api',
  'request',
  'execute',
]);

const READ_STYLE = /^(?:get|list|search|read|fetch)(?:[_\-A-Z]|$)/u;
const DELETE_STYLE = /^(?:delete|remove|destroy)(?:[_\-A-Z]|$)/u;

/** The tools, or why they could not be read. */
function readTools(
  input: ConnectorInspectionInput,
): { readonly tools: Json[] } | { readonly done: Verdict } {
  const listed = (input.report.mcp ?? []).some(
    (r) => r.method === 'tools/list',
  );
  if (!listed)
    return {
      done: {
        state: 'couldnt_check',
        detail: 'The tools could not be read, so this was not checked.',
      },
    };
  if (unfinishedLists(input.report.mcp).includes('tools/list'))
    return {
      done: {
        state: 'couldnt_check',
        detail:
          'The server stopped answering before its last page of tools, so this was not checked.',
      },
    };
  return { tools: inspectedTools(input.report.mcp) };
}

const nameOf = (tool: Json): string =>
  typeof tool.name === 'string' ? tool.name : '';

const list = (names: readonly string[]): string => {
  if (names.length > 3)
    return `${names.slice(0, 3).join(', ')} and ${String(names.length - 3)} more`;
  const last = names.at(-1) ?? '';
  return names.length > 1
    ? `${names.slice(0, -1).join(', ')} and ${last}`
    : last;
};

export function toolTitles(input: ConnectorInspectionInput): Verdict {
  const read = readTools(input);
  if ('done' in read) return read.done;
  const untitled = read.tools.filter((t) => toolTitle(t) === null).map(nameOf);
  return untitled.length
    ? {
        state: 'failed',
        detail: `${String(untitled.length)} of ${String(read.tools.length)} tools have no title: ${list(untitled)}.`,
      }
    : {
        state: 'passed',
        detail: `All ${String(read.tools.length)} tools have a title.`,
      };
}

export function toolNamesUnique(input: ConnectorInspectionInput): Verdict {
  const read = readTools(input);
  if ('done' in read) return read.done;
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const name of read.tools.map(nameOf)) {
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  return repeated.size
    ? {
        state: 'failed',
        detail: `More than one tool is named ${list([...repeated])}.`,
      }
    : {
        state: 'passed',
        detail: `All ${String(read.tools.length)} tool names are unique.`,
      };
}

export function toolNameLength(input: ConnectorInspectionInput): Verdict {
  const read = readTools(input);
  if ('done' in read) return read.done;
  const long = read.tools
    .map(nameOf)
    .filter((name) => name.length > TOOL_NAME_LIMIT);
  return long.length
    ? {
        state: 'failed',
        detail: `${String(long.length)} tool names are longer than ${String(TOOL_NAME_LIMIT)} characters: ${list(long)}.`,
      }
    : {
        state: 'passed',
        detail: `All tool names are ${String(TOOL_NAME_LIMIT)} characters or fewer.`,
      };
}

/**
 * The hints each directory asks every tool for (read 2026-11-12). Claude
 * asks for "the applicable hint": readOnlyHint or destructiveHint. ChatGPT
 * asks for readOnlyHint, destructiveHint and openWorldHint, each an explicit
 * boolean.
 */
const REQUIRED_HINTS = {
  claude: { all: false, hints: ['readOnlyHint', 'destructiveHint'] },
  chatgpt: {
    all: true,
    hints: ['readOnlyHint', 'destructiveHint', 'openWorldHint'],
  },
} as const;

export function toolHints(input: ConnectorInspectionInput): Verdict {
  const read = readTools(input);
  if ('done' in read) return read.done;
  const { all, hints } = REQUIRED_HINTS[input.platform];
  const set = (tool: Json, hint: string): boolean =>
    object(tool.annotations) && typeof tool.annotations[hint] === 'boolean';
  const missing = read.tools
    .filter((tool) =>
      all
        ? !hints.every((hint) => set(tool, hint))
        : !hints.some((hint) => set(tool, hint)),
    )
    .map(nameOf);
  const asked = all
    ? 'readOnlyHint, destructiveHint and openWorldHint as true or false'
    : 'readOnlyHint or destructiveHint';
  return missing.length
    ? {
        state: 'failed',
        detail: `${String(missing.length)} of ${String(read.tools.length)} tools do not set ${asked}: ${list(missing)}.`,
        fix: all
          ? 'Set readOnlyHint, destructiveHint and openWorldHint on every tool, each as an explicit true or false.'
          : 'Set readOnlyHint: true on every tool that only reads, and destructiveHint: true on every tool that changes or deletes data.',
      }
    : {
        state: 'passed',
        detail: `All ${String(read.tools.length)} tools set ${asked}.`,
      };
}

/**
 * A tool that sends any request it is given: an input schema with `method`
 * beside `path`, `url` or `endpoint`, or a name that says only "request".
 */
function catchAll(tool: Json): boolean {
  if (GENERIC_TOOL_NAMES.has(nameOf(tool).toLowerCase())) return true;
  const schema = object(tool.inputSchema) ? tool.inputSchema : {};
  const properties = object(schema.properties) ? schema.properties : {};
  return (
    Object.hasOwn(properties, 'method') &&
    ['path', 'url', 'endpoint'].some((key) => Object.hasOwn(properties, key))
  );
}

export function toolCatchAll(input: ConnectorInspectionInput): Verdict {
  const read = readTools(input);
  if ('done' in read) return read.done;
  const broad = read.tools.filter(catchAll).map(nameOf);
  return broad.length
    ? {
        state: 'failed',
        detail: `${list(broad)} sends any request it is given.`,
      }
    : { state: 'passed', detail: 'No tool sends any request it is given.' };
}

/**
 * Warnings only: a name is a hint of what a tool does, not proof. A tool
 * named to read without readOnlyHint, one named to delete without
 * destructiveHint, and one with no description.
 */
export function toolDescriptionsMatch(
  input: ConnectorInspectionInput,
): Verdict {
  const read = readTools(input);
  if ('done' in read) return read.done;
  const hint = (tool: Json, key: string): boolean =>
    object(tool.annotations) && tool.annotations[key] === true;
  const problems = read.tools.flatMap((tool) => {
    const name = nameOf(tool);
    const found: string[] = [];
    if (READ_STYLE.test(name) && !hint(tool, 'readOnlyHint'))
      found.push(`${name} reads by its name but has no readOnlyHint`);
    if (DELETE_STYLE.test(name) && !hint(tool, 'destructiveHint'))
      found.push(`${name} deletes by its name but has no destructiveHint`);
    if (typeof tool.description !== 'string' || tool.description.trim() === '')
      found.push(`${name} has no description`);
    return found;
  });
  if (!problems.length)
    return {
      state: 'passed',
      detail: 'Every tool is described, and its hints agree with its name.',
    };
  const [first] = problems;
  return {
    state: 'warning',
    detail:
      problems.length === 1
        ? `${String(first)}.`
        : `${String(first)}, and ${String(problems.length - 1)} more.`,
  };
}

/**
 * Whether the runner came to hold a client at the authorization server
 * without one being set up by hand. Only a sign-in the runner attempted says.
 */
export function clientRegistration(
  input: ConnectorInspectionInput,
): Verdict | null {
  const { registration } = input.report;
  if (input.credential !== 'login')
    return input.report.challenge?.status === 401
      ? {
          state: 'couldnt_check',
          detail:
            'No test account is saved for this server, so signing in was not tried.',
        }
      : null;
  if (registration === null)
    return {
      state: 'couldnt_check',
      detail: 'Signing in stopped before a client was registered.',
    };
  // A client metadata document or a stored client is only held, not yet
  // accepted: the authorization server accepts it by issuing the token the
  // MCP session was then opened with, so no session means no answer.
  const accepted = input.report.mcp !== null;
  switch (registration.kind) {
    case 'client_metadata_document':
      return accepted
        ? {
            state: 'passed',
            detail:
              'The authorization server accepted our client metadata document.',
          }
        : {
            state: 'couldnt_check',
            detail:
              'Signing in did not finish, so whether the authorization server accepts our client metadata document is not known.',
          };
    case 'stored':
      return accepted
        ? {
            state: 'passed',
            detail:
              'The client registered by an earlier check is still accepted.',
          }
        : {
            state: 'couldnt_check',
            detail:
              'Signing in did not finish, so whether the client registered by an earlier check is still accepted is not known.',
          };
    case 'registered':
      return {
        state: 'passed',
        detail: 'Dynamic client registration gave us a client.',
      };
    case 'refused':
      return {
        state: 'failed',
        detail:
          registration.status === null
            ? 'The authorization server offers no way to register a client.'
            : `The authorization server refused to register a client (HTTP ${String(registration.status)}).`,
      };
  }
}

/** A page read that answered 2xx with a body. */
function reachable(input: ConnectorInspectionInput, url: string): boolean {
  const page = input.report.pages.find((p) => p.url === url);
  return (
    page !== undefined &&
    page.status !== null &&
    page.status >= 200 &&
    page.status < 300 &&
    page.nonEmpty
  );
}

export function publicPages(input: ConnectorInspectionInput): Verdict {
  const required = REQUIRED_PAGES[input.platform];
  const unknown = required.filter((page) => input.pages[page] === null);
  const answered = (page: (typeof required)[number]) => {
    const url = input.pages[page];
    return url !== null && input.report.pages.some((p) => p.url === url);
  };
  // Named but never read: the check ran out of time, or the vault named it
  // after the check began. Not read is not unreachable.
  const unread = required.filter(
    (page) => input.pages[page] !== null && !answered(page),
  );
  const unreachable = required.filter((page) => {
    const url = input.pages[page];
    return url !== null && answered(page) && !reachable(input, url);
  });
  if (unreachable.length)
    return {
      state: 'failed',
      detail: `The ${list(unreachable)} page${unreachable.length > 1 ? 's do' : ' does'} not answer with a page.`,
    };
  if (unknown.length)
    return {
      state: 'couldnt_check',
      detail: `The Brand Vault names no ${list(unknown)} page, so ${unknown.length > 1 ? 'they were' : 'it was'} not read.`,
    };
  if (unread.length)
    return {
      state: 'couldnt_check',
      detail: `The check did not get to read the ${list(unread)} page${unread.length > 1 ? 's' : ''}.`,
      fix: 'Run the check again.',
    };
  return {
    state: 'passed',
    detail: `The ${list(required)} pages answer.`,
  };
}

export function domainVerification(input: ConnectorInspectionInput): Verdict {
  const url = domainVerificationUrl(input.serverUrl);
  if (!input.report.pages.some((p) => p.url === url))
    return {
      state: 'couldnt_check',
      detail: 'The domain verification file was not read.',
    };
  return reachable(input, url)
    ? {
        state: 'passed',
        detail: 'The domain verification file is served.',
      }
    : {
        state: 'failed',
        detail:
          'Nothing is served at /.well-known/openai-apps-challenge on the MCP server’s host.',
      };
}
