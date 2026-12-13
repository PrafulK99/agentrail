import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check } from '../../domain/outcome.js';
import { mediaType } from '../foundations/http.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  judged,
  warning,
} from '../outcomes.js';
import { VIEW_ACCEPT, probeAt } from '../probes.js';
import { metadata, object } from '../api-auth/metadata.js';
import {
  connectedServers,
  handshake,
  leastOf,
  speaksOnly2026,
  tools,
} from './mcp-checks.js';
import {
  listedResources,
  listedTools,
  mcpMalformed,
  mcpReads,
  mcpViews,
  readContents,
  toolViewUri,
  viewFacts,
  viewHtml,
  type McpRead,
  type McpView,
} from './mcp-views.js';

type Json = Record<string, unknown>;

/** The media type MCP Apps gives an app's HTML view. */
const MCP_APP_MIME = 'text/html;profile=mcp-app';
/** A media type as RFC 6838 shapes it: type/subtype, then any parameters. */
const MEDIA_TYPE =
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:\s*;.*)?$/i;

/**
 * A read the scan itself cut short (its budget, a timeout, a dropped stream):
 * it says nothing about the server, so the checks reading it are
 * couldn't-check, while the server's own MCP errors are still judged.
 */
function cutOff(reasonCode: string | null): boolean {
  return (
    reasonCode !== null &&
    (reasonCode.startsWith('collection.') ||
      reasonCode === 'mcp.interrupted_stream' ||
      reasonCode === 'mcp.not_observed')
  );
}

/**
 * The scan ran out of its own time (its deadline, or cancelled): a probe it
 * then never sent says nothing about the server.
 */
function outOfTime(reasonCode: string | null): boolean {
  return (
    reasonCode === 'collection.deadline_exhausted' ||
    reasonCode === 'collection.cancelled'
  );
}

export const mcpErrorHandling: Check = ({ bundle }) => {
  const id = 'mcp-error-handling';
  const read = connectedServers(bundle, id);
  if ('done' in read) return read.done;
  // The method sends an invalid tools/call and a malformed request; the
  // collector sends only MCP read methods, so its malformed request is a
  // resources/read without the uri it requires.
  return leastOf(
    read.connected.map((s) => {
      const m = mcpMalformed(s.o);
      const handshakeReason =
        object(s.o.payload) &&
        object(s.o.payload.mcp) &&
        typeof s.o.payload.mcp.reasonCode === 'string'
          ? s.o.payload.mcp.reasonCode
          : null;
      // Not sent: the method calls that not applicable when the scan's time
      // ran out first.
      if (m === null)
        return outOfTime(handshakeReason)
          ? judged(id, NOT_APPLICABLE, 'mcp.probe_out_of_time', [s.o])
          : judged(id, COULDNT_CHECK, 'collection.not_observed', [s.o]);
      if (outOfTime(m.reasonCode))
        return judged(id, NOT_APPLICABLE, 'mcp.probe_out_of_time', [s.o]);
      // A probe that timed out earns nothing (an http.timeout falls to the
      // failure below); the scan's own other cut-offs say nothing.
      if (cutOff(m.reasonCode))
        return judged(id, COULDNT_CHECK, 'collection.unreadable', [s.o], {
          details: { cause: m.reasonCode ?? '' },
        });
      const structured =
        m.reasonCode === null &&
        m.error !== null &&
        Number.isInteger(m.error.code) &&
        typeof m.error.message === 'string';
      return judged(
        id,
        structured ? PASSED : FAILED,
        structured ? 'mcp.structured_errors' : 'mcp.unstructured_errors',
        [s.o],
        { details: { url: s.o.requestedUrl } },
      );
    }),
  );
};

/** A resource read that works: valid media type, content that is not empty. */
function readWorks(read: McpRead, listed: Json | undefined): boolean {
  if (read.reasonCode !== null) return false;
  const contents = readContents(read);
  return (
    contents.length > 0 &&
    contents.every((c) => {
      const mime =
        typeof c.mimeType === 'string'
          ? c.mimeType
          : typeof listed?.mimeType === 'string'
            ? listed.mimeType
            : '';
      const content =
        (typeof c.text === 'string' && c.text.length > 0) ||
        (typeof c.blob === 'string' && c.blob.length > 0);
      return MEDIA_TYPE.test(mime) && content;
    })
  );
}

/**
 * The points a share of working resources earns: the method grades the
 * ratio with 75/50/25 thresholds; read as all 3 points from 75%, 2 from 50%,
 * 1 from 25%, none below.
 */
function resourceShareVerdict(share: number) {
  if (share >= 0.75) return PASSED;
  if (share >= 0.5) return warning(2);
  if (share >= 0.25) return warning(1);
  return FAILED;
}

export const mcpResourceQuality: Check = ({ bundle }) => {
  const id = 'mcp-resource-quality';
  const read = connectedServers(bundle, id);
  if ('done' in read) return read.done;
  return leastOf(
    read.connected.map((server) => {
      // The method's validator cannot read a 2026-07-28-only server yet.
      if (speaksOnly2026(server))
        return judged(id, NOT_APPLICABLE, 'mcp.only_2026', [server.o], {
          details: { url: server.o.requestedUrl },
        });
      const caps = handshake(server)?.capabilities;
      if (!object(caps) || !Object.hasOwn(caps, 'resources'))
        return judged(id, NOT_APPLICABLE, 'mcp.no_resources_capability', [
          server.o,
        ]);
      const listed = listedResources(server.o);
      // Declares resources but lists none: nothing to read.
      if (!listed.length)
        return judged(
          id,
          NOT_APPLICABLE,
          'mcp.resources_empty_listing',
          [server.o],
          {
            details: { url: server.o.requestedUrl },
          },
        );
      const reads = mcpReads(server.o);
      if (reads === null)
        return judged(id, COULDNT_CHECK, 'collection.not_observed', [server.o]);
      let working = 0;
      for (const item of listed) {
        const r = reads.find((x) => x.uri === item.uri);
        if (r && cutOff(r.reasonCode))
          return judged(
            id,
            COULDNT_CHECK,
            'collection.unreadable',
            [server.o],
            {
              details: { cause: r.reasonCode ?? '' },
            },
          );
        if (r && readWorks(r, item)) working += 1;
      }
      const details = { read: working, total: listed.length };
      const verdict = resourceShareVerdict(working / listed.length);
      return judged(
        id,
        verdict,
        working ? 'mcp.resources_read' : 'mcp.resources_broken',
        [server.o],
        { details },
      );
    }),
  );
};

/** The tools that name a `ui://` view to render (MCP Apps `_meta.ui`). */
function uiTools(bundle: CaptureBundle): Json[] {
  const read = connectedServers(bundle, 'mcp-app-registry');
  if ('done' in read) return [];
  return read.connected.flatMap(tools).filter((t) => {
    const ui = toolViewUri(t);
    return ui !== null && ui.startsWith('ui://');
  });
}

function viewServers(views: readonly McpView[]): Observation[] {
  return [...new Set(views.map((v) => v.server))];
}

export const mcpAppRegistry: Check = ({ bundle }) => {
  // Views: ui:// resources listed, and ui:// views tools name. Without one,
  // the method fails a product it judges to have an in-agent UI surface and
  // calls one without it not applicable; that judgement is not published,
  // so no views stays a fail.
  const views = mcpViews(bundle.observations);
  if (!views.length)
    return judged('mcp-app-registry', FAILED, 'mcp_apps.none', []);
  return judged(
    'mcp-app-registry',
    PASSED,
    'mcp_apps.found',
    viewServers(views),
    {
      details: { resources: views.length, tools: uiTools(bundle).length },
    },
  );
};

/** The views' reads, or the outcome when a view was never read. */
function readViews(bundle: CaptureBundle, id: CatalogId) {
  const views = mcpViews(bundle.observations);
  // The method: not applicable when no MCP App is detected.
  if (!views.length)
    return { done: judged(id, NOT_APPLICABLE, 'mcp_apps.none', []) } as const;
  const cut = views.find((v) => v.read && cutOff(v.read.reasonCode));
  if (cut)
    return {
      done: judged(id, COULDNT_CHECK, 'collection.unreadable', [cut.server], {
        details: { cause: cut.read?.reasonCode ?? '' },
      }),
    } as const;
  if (views.some((v) => !v.read))
    return {
      done: judged(
        id,
        COULDNT_CHECK,
        'collection.not_observed',
        viewServers(views),
      ),
    } as const;
  return { views } as const;
}

/** A `_meta.ui.visibility` as MCP Apps shapes it: an array of "model" and "app". */
function visibilityValid(tool: Json): boolean {
  const meta = object(tool._meta) ? tool._meta : {};
  const visibility = object(meta.ui) ? meta.ui.visibility : undefined;
  return (
    visibility === undefined ||
    (Array.isArray(visibility) &&
      visibility.every((v) => v === 'model' || v === 'app'))
  );
}

export const mcpAppsUiQuality: Check = ({ bundle }) => {
  const id = 'mcp-apps-ui-quality';
  const all = mcpViews(bundle.observations);
  // Required whenever the site has an MCP App: not applicable without one.
  if (!all.length) return judged(id, NOT_APPLICABLE, 'mcp_apps.none', []);
  // A view the scan did not read (its time, a dropped stream) says nothing
  // about the server and costs nothing, as the method treats one it did
  // not read.
  const views = all.filter((v) => v.read && !cutOff(v.read.reasonCode));
  if (!views.length)
    return judged(
      id,
      COULDNT_CHECK,
      'collection.not_observed',
      viewServers(all),
    );
  // Per rule, how many views meet it: all views meeting every rule pass, no
  // view meeting any rule fails, anything between is a part.
  const rules = [
    'the MCP App media type',
    '<!DOCTYPE html>',
    'a color-scheme meta tag naming dark',
  ];
  const met = rules.map(() => 0);
  for (const view of views) {
    const contents = view.read ? readContents(view.read) : [];
    const html = view.read ? viewHtml(view.read) : null;
    const mime =
      contents.length > 0 &&
      contents.every(
        (c) =>
          typeof c.mimeType === 'string' &&
          c.mimeType.replace(/\s+/g, '').toLowerCase() === MCP_APP_MIME,
      );
    const facts = html ? viewFacts(html) : null;
    [mime, !!facts?.doctype, !!facts?.darkMode].forEach((ok, i) => {
      if (ok) met[i] = (met[i] ?? 0) + 1;
    });
  }
  const evidence = viewServers(views);
  // Every tool's resourceUri must name a ui:// view the server returns:
  // one outside ui://, or one its read cannot return, leaves at most 1
  // point. A _meta.ui.visibility that is not an array of "model" and "app"
  // costs 1.
  const named = bundle.observations
    .filter((o) => metadata(o)?.operation === 'mcp.runtime')
    .flatMap((o) =>
      listedTools(o).flatMap((t) => {
        const uri = toolViewUri(t);
        return uri === null ? [] : [{ o, t, uri }];
      }),
    );
  const badUri = named.find(({ o, uri }) => {
    if (!uri.startsWith('ui://')) return true;
    const view = all.find(
      (v) => v.server.requestedUrl === o.requestedUrl && v.uri === uri,
    );
    // Unread by the scan: costs nothing.
    if (!view?.read || cutOff(view.read.reasonCode)) return false;
    return view.read.reasonCode !== null || !readContents(view.read).length;
  });
  const badVisibility = named.find(({ t }) => !visibilityValid(t));
  const missing = rules.filter((_, i) => met[i] !== views.length);
  const details = {
    missing: missing.join(', '),
    uri: badUri?.uri ?? '',
    tool: typeof badVisibility?.t.name === 'string' ? badVisibility.t.name : '',
  };
  let earned: number;
  if (!missing.length) earned = 4;
  else if (met.every((n) => n === 0)) earned = 0;
  // Part of the published markup rules hold: how the method scores part is
  // not published, nor what it counts as a hardcoded secret.
  else
    return judged(id, COULDNT_CHECK, 'method.unpublished', evidence, {
      details,
    });
  if (badUri) earned = Math.min(earned, 1);
  if (badVisibility) earned = Math.max(0, earned - 1);
  if (earned === 4) return judged(id, PASSED, 'mcp_apps.ui_quality', evidence);
  return judged(
    id,
    earned > 0 ? warning(earned) : FAILED,
    missing.length
      ? 'mcp_apps.ui_quality_none'
      : badUri
        ? 'mcp_apps.view_uri_unreadable'
        : 'mcp_apps.visibility_invalid',
    evidence,
    { details },
  );
};

export const mcpViewDomain: Check = ({ bundle }) => {
  const id = 'mcp-view-domain';
  const got = readViews(bundle, id);
  if ('done' in got) return got.done;
  const evidence: Observation[] = viewServers(got.views);
  // Only a 401 or 403 fails; any other sign that a view is not public HTML
  // is ambiguous, which the method scores a warning without publishing its
  // points, so it is not scored here.
  let ambiguous: string | null = null;
  for (const view of got.views) {
    const html = view.read ? viewHtml(view.read) : null;
    const facts = html ? viewFacts(html) : null;
    if (!facts) {
      ambiguous ??= view.uri;
      continue;
    }
    if (!facts.external) {
      // Inline: HTML with its doctype and no login form.
      if (!facts.doctype || facts.passwordField) ambiguous ??= view.uri;
      continue;
    }
    // A view that loads from a web address: that page, public and HTML.
    const page = probeAt(
      bundle.observations,
      facts.external,
      'GET',
      VIEW_ACCEPT,
    );
    if (!page || page.response.status === null)
      return judged(id, COULDNT_CHECK, 'collection.not_observed', evidence);
    evidence.push(page);
    if (page.response.status === 401 || page.response.status === 403)
      return judged(id, FAILED, 'mcp_view.auth_wall', evidence, {
        details: { uri: facts.external, status: page.response.status },
      });
    const pageFacts =
      page.response.text !== null ? viewFacts(page.response.text) : null;
    if (
      page.response.status !== 200 ||
      mediaType(page) !== 'text/html' ||
      pageFacts?.passwordField !== false
    )
      ambiguous ??= facts.external;
  }
  if (ambiguous !== null)
    return judged(id, COULDNT_CHECK, 'method.unpublished', evidence, {
      details: { uri: ambiguous },
    });
  return judged(id, PASSED, 'mcp_view.public', evidence);
};

/** The `_meta.ui.csp` an item declares, or undefined. */
function cspOf(item: Json): unknown {
  return object(item._meta) && object(item._meta.ui)
    ? item._meta.ui.csp
    : undefined;
}

/** The directive groups MCP Apps reads from `_meta.ui.csp`. */
const CSP_GROUPS = [
  'connectDomains',
  'resourceDomains',
  'frameDomains',
  'baseUriDomains',
];

/** A source that allows any host: a bare *, a wildcard host, or a scheme alone (https:, data:). */
function looseSource(source: unknown): boolean {
  return (
    typeof source === 'string' &&
    (source.includes('*') || /^[a-z][a-z0-9+.-]*:$/iu.test(source.trim()))
  );
}

export const mcpViewCsp: Check = ({ bundle }) => {
  const id = 'mcp-view-csp';
  const got = readViews(bundle, id);
  if ('done' in got) return got.done;
  const evidence = viewServers(got.views);
  // A view the server could not return is not readable.
  const readable = got.views.filter(
    (v) => v.read && v.read.reasonCode === null && readContents(v.read).length,
  );
  if (!readable.length)
    return judged(id, FAILED, 'mcp_view.unreadable', evidence, {
      details: { uri: got.views[0]?.uri ?? '' },
    });
  // Per view, how many groups allow any host; the loosest view decides.
  // The csp on the resources/read content item is the one hosts read; the
  // listing's (a draft-spec location) is read only when the item has none.
  let worst = { loose: 0, uri: '', listingOnly: false };
  let declared = 0;
  for (const view of readable) {
    const item = (view.read ? readContents(view.read) : []).find(
      (c) => cspOf(c) !== undefined,
    );
    const csp = item ? cspOf(item) : cspOf(view.listed);
    if (csp === undefined) continue;
    declared += 1;
    const loose = CSP_GROUPS.filter((g) => {
      const list = object(csp) ? csp[g] : undefined;
      return Array.isArray(list) && list.some(looseSource);
    }).length;
    if (loose > worst.loose || !worst.uri)
      worst = { loose, uri: view.uri, listingOnly: !item };
  }
  const details = {
    views: readable.length,
    declared,
    uri: worst.uri,
    groups: worst.loose,
    listing: worst.listingOnly ? 'yes' : 'no',
  };
  // Omitted (hosts apply their restrictive default) or specific origins: 4.
  if (worst.loose === 0)
    return judged(
      id,
      PASSED,
      declared ? 'mcp_view.specific_csp' : 'mcp_view.default_csp',
      evidence,
      { details },
    );
  return judged(
    id,
    warning(worst.loose === 1 ? 2 : 1),
    'mcp_view.loose_csp',
    evidence,
    { details },
  );
};

export const a2uiSupport: Check = ({ bundle }) => {
  // mcpViews holds both kinds of structural evidence: ui:// resources and
  // the ui:// views tools name in their UI metadata.
  const views = mcpViews(bundle.observations);
  if (views.length)
    return judged('a2ui-support', PASSED, 'a2ui.mcp_apps', viewServers(views), {
      details: { resources: views.length },
    });
  // Without MCP App views, the method fails a product it judges to have an
  // in-agent UI surface and leaves out one it judges not to; docs or
  // homepage mentions of A2UI cap at a warning whose points it does not
  // publish. Neither judgement is published, so this is not judged.
  return judged('a2ui-support', COULDNT_CHECK, 'method.unpublished', []);
};

export const mcpProbeChecks: Partial<Record<CatalogId, Check>> = {
  'mcp-error-handling': mcpErrorHandling,
  'mcp-resource-quality': mcpResourceQuality,
  'mcp-app-registry': mcpAppRegistry,
  'mcp-apps-ui-quality': mcpAppsUiQuality,
  'mcp-view-domain': mcpViewDomain,
  'mcp-view-csp': mcpViewCsp,
  'a2ui-support': a2uiSupport,
};
