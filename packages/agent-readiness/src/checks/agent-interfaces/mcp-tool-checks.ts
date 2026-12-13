import type { CaptureBundle } from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check } from '../../domain/outcome.js';
import { object } from '../api-auth/metadata.js';
import { readabilityHeuristic } from '../foundations/http.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  judged,
  warning,
} from '../outcomes.js';
import { resolve } from '../api-auth/api-description-checks.js';
import {
  connectedServers,
  handshake,
  leastOf,
  tools,
  unfinished,
  type Server,
} from './mcp-checks.js';
import { metaSchemaValid } from './schema.js';
import { mcpViews, viewHtml } from './mcp-views.js';

type Json = Record<string, unknown>;

/** Instructions this long or longer say what the server is for, as the method asks. */
export const INSTRUCTIONS_MINIMUM = 100;
/** The share of tools with an output schema that earns the full bonus. */
export const OUTPUT_SCHEMA_SHARE = 0.8;

/**
 * The connected servers with tools to grade, or the outcome when the scan
 * reached none, did not finish a tool list, or none lists a tool.
 */
function graded(bundle: CaptureBundle, id: CatalogId) {
  const read = connectedServers(bundle, id);
  if ('done' in read) return { done: read.done } as const;
  const cut = unfinished(id, read.connected, 'tools/list');
  if (cut) return { done: cut } as const;
  const withTools = read.connected.filter((s) => tools(s).length > 0);
  if (!withTools.length)
    return {
      done: judged(
        id,
        NOT_APPLICABLE,
        'mcp.no_tools',
        read.connected.map((s) => s.o),
      ),
    } as const;
  return { servers: withTools } as const;
}

/**
 * A share of a check's points, to two decimals, as the scoring model keeps them;
 * a share short of the whole stays a hundredth below all the points.
 */
function share(part: number, whole: number, points: number): number {
  const rounded = Math.round((part / whole) * points * 100) / 100;
  return part < whole ? Math.min(rounded, points - 0.01) : rounded;
}

export const mcpInstructions: Check = ({ bundle }) => {
  const id = 'mcp-instructions';
  const got = graded(bundle, id);
  if ('done' in got) return got.done;
  // The handshake's instructions: the initialize result, or the 2026
  // server/discover result, which carries the same field. Every server is
  // judged; the one with the least decides.
  const least = got.servers
    .map((s) => {
      const instructions = handshake(s)?.instructions;
      return {
        s,
        characters:
          typeof instructions === 'string' ? instructions.trim().length : 0,
      };
    })
    .reduce((a, b) => (b.characters < a.characters ? b : a));
  const details = {
    url: least.s.o.requestedUrl,
    characters: least.characters,
  };
  const evidence = got.servers.map((s) => s.o);
  if (least.characters === 0)
    return judged(id, FAILED, 'mcp.instructions_none', evidence, { details });
  if (least.characters < INSTRUCTIONS_MINIMUM)
    return judged(id, warning(0.5), 'mcp.instructions_short', evidence, {
      details,
    });
  return judged(id, PASSED, 'mcp.instructions', evidence, { details });
};

/** A tool name's words: snake_case, kebab-case and camelCase split, lower-cased. */
function nameWords(name: string): Set<string> {
  return new Set(
    name
      .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter(Boolean),
  );
}

/**
 * Two names set their tools apart when one has a word the other lacks
 * (list_prices, list_coupons); a version number (search, search_v2) or a
 * change of case or separator (get_user, getUser) does not.
 */
function namesApart(a: string, b: string): boolean {
  const version = /^v?\d+$/u;
  const wa = [...nameWords(a)].filter((w) => !version.test(w));
  const wb = [...nameWords(b)].filter((w) => !version.test(w));
  return wa.some((w) => !wb.includes(w)) || wb.some((w) => !wa.includes(w));
}

/**
 * Whether two descriptions' wording mostly overlaps: the share of words they
 * share (Jaccard over word sets) at the threshold the engine already uses for
 * "the same text", `readabilityHeuristic.soft404Jaccard`. This is the measure
 * `soft404Similarity` (foundations/http.ts) applies; that helper is not
 * called because its 20-word floor exists for page bodies, and tool
 * descriptions are mostly shorter, so it would never find two overlapping.
 * A word-set Jaccard is one line over a Set, so no package is added for it.
 */
function overlapping(a: string, b: string): boolean {
  const words = (text: string) =>
    new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const wa = words(a),
    wb = words(b);
  const union = new Set([...wa, ...wb]).size;
  if (!union) return false;
  const shared = [...wa].filter((w) => wb.has(w)).length;
  return shared / union >= readabilityHeuristic.soft404Jaccard;
}

export const mcpToolDisambiguation: Check = ({ bundle }) => {
  const id = 'mcp-tool-disambiguation';
  const got = graded(bundle, id);
  if ('done' in got) return got.done;
  const evidence = got.servers.map((s) => s.o);
  // Tools are told apart within a server: an agent picks among one server's
  // tools.
  const perServer = got.servers.map((s) =>
    tools(s).flatMap((t) =>
      typeof t.name === 'string' &&
      typeof t.description === 'string' &&
      t.description.trim()
        ? [{ name: t.name, description: t.description }]
        : [],
    ),
  );
  const described = perServer.flat().length;
  if (described < 2)
    return judged(id, NOT_APPLICABLE, 'mcp.too_few_described', evidence, {
      details: { described },
    });
  const mistaken: { tool: string; other: string }[] = [];
  for (const list of perServer)
    for (const tool of list) {
      const other = list.find(
        (o) =>
          o !== tool &&
          overlapping(tool.description, o.description) &&
          !namesApart(tool.name, o.name),
      );
      if (other) mistaken.push({ tool: tool.name, other: other.name });
    }
  const distinct = described - mistaken.length;
  const first = mistaken[0];
  if (!first)
    return judged(id, PASSED, 'mcp.tools_distinct', evidence, {
      details: { described },
    });
  const earned = share(distinct, described, 2);
  return judged(
    id,
    earned > 0 ? warning(earned) : FAILED,
    'mcp.tools_mistakable',
    evidence,
    { details: { described, distinct, tool: first.tool, other: first.other } },
  );
};

/**
 * An output schema that says what the result holds: a bare
 * `{"type":"object"}`, or one whose `properties` is empty, says nothing.
 */
function describesResult(schema: unknown): boolean {
  if (!object(schema)) return false;
  if (object(schema.properties) && Object.keys(schema.properties).length)
    return true;
  if (object(schema.additionalProperties) || object(schema.items)) return true;
  return ['oneOf', 'anyOf', 'allOf', '$ref', 'patternProperties'].some((k) =>
    Object.hasOwn(schema, k),
  );
}

export const mcpOutputSchema: Check = ({ bundle }) => {
  const id = 'mcp-output-schema';
  // The method calls this not applicable on a docs server, whose results are
  // text. The engine has no rule telling a docs server from a product one,
  // so every connected server's tools are counted.
  const got = graded(bundle, id);
  if ('done' in got) return got.done;
  const all = got.servers.flatMap(tools);
  const declared = all.filter((t) => describesResult(t.outputSchema)).length;
  const details = { declared, tools: all.length };
  const evidence = got.servers.map((s) => s.o);
  // A bonus: what it earns is the share of tools times its points (readiness.example.com,
  // 2 of 20: 0.3; shopify.com, 29 of 37: 2.35); 80% or more earns all of
  // them, since tools that return only prose or images still count.
  if (declared / all.length >= OUTPUT_SCHEMA_SHARE)
    return judged(id, PASSED, 'mcp.output_schemas', evidence, { details });
  if (!declared)
    return judged(id, FAILED, 'mcp.output_schemas', evidence, { details });
  return judged(
    id,
    warning(share(declared, all.length, 3)),
    'mcp.output_schemas',
    evidence,
    { details },
  );
};

/** A tool for checkout or a cart, by a word of its name. */
function checkoutTool(name: string): boolean {
  const words = nameWords(name);
  return words.has('checkout') || words.has('cart');
}

/** The `ui://` view a tool renders (MCP Apps `_meta.ui.resourceUri`), or null. */
function viewOf(tool: Json): string | null {
  const meta = object(tool._meta) ? tool._meta : {};
  const uri = object(meta.ui) ? meta.ui.resourceUri : meta['ui/resourceUri'];
  return typeof uri === 'string' && uri.startsWith('ui://') ? uri : null;
}

/**
 * A view that hands the person off to pay: it asks the host to open the
 * payment page (`ui/open-link`, `app.openLink` in the SDK), or calls one of
 * its server's checkout or payment tools (`tools/call`, `callServerTool` in
 * the SDK) by name.
 */
function handsOff(html: string, server: Server): boolean {
  if (/ui\/open-link|\bopenLink\s*\(/u.test(html)) return true;
  if (!/tools\/call|callServerTool/u.test(html)) return false;
  return tools(server).some((t) => {
    if (typeof t.name !== 'string') return false;
    const words = nameWords(t.name);
    return (
      (words.has('checkout') || words.has('pay') || words.has('payment')) &&
      html.includes(t.name)
    );
  });
}

export const mcpAppsCheckoutView: Check = ({ bundle }) => {
  const id = 'mcp-apps-checkout-view';
  const read = connectedServers(bundle, id);
  if ('done' in read) return read.done;
  const cut = unfinished(id, read.connected, 'tools/list');
  if (cut) return cut;
  const found = read.connected.flatMap((s) =>
    tools(s).flatMap((t) =>
      typeof t.name === 'string' && checkoutTool(t.name)
        ? [{ s, name: t.name, view: viewOf(t) }]
        : [],
    ),
  );
  const evidence = read.connected.map((s) => s.o);
  if (!found.length)
    return judged(id, NOT_APPLICABLE, 'mcp_apps.no_checkout_tool', evidence);
  const rendering = found.flatMap((f) =>
    f.view === null ? [] : [{ ...f, view: f.view }],
  );
  if (!rendering.length)
    return judged(id, FAILED, 'mcp_apps.checkout_no_view', evidence, {
      details: {
        count: found.length,
        tools: found
          .slice(0, 3)
          .map((f) => f.name)
          .join(', '),
      },
    });
  const views = mcpViews(bundle.observations);
  const withHtml = rendering.map((f) => {
    const view = views.find(
      (v) => v.server.requestedUrl === f.s.o.requestedUrl && v.uri === f.view,
    );
    const html = view?.read ? viewHtml(view.read) : null;
    return { ...f, html };
  });
  const handing = withHtml.find(
    (f) => f.html !== null && handsOff(f.html, f.s),
  );
  if (handing)
    return judged(id, PASSED, 'mcp_apps.checkout_handoff', [handing.s.o], {
      details: { tool: handing.name, uri: handing.view },
    });
  // A view the scan did not read (not listed, or its read cut short) may
  // hand off: nothing is known.
  const unread = withHtml.find((f) => f.html === null);
  if (unread)
    return judged(id, COULDNT_CHECK, 'collection.not_observed', [unread.s.o]);
  // Emerging: the method scores a view without a handoff a warning and
  // publishes no part score for it, so it earns nothing.
  return judged(
    id,
    warning(0),
    'mcp_apps.checkout_no_handoff',
    [...new Set(withHtml.map((f) => f.s.o))],
    {
      details: {
        tool: withHtml.map((f) => f.name).join(', '),
        uri: [...new Set(withHtml.map((f) => f.view))].join(', '),
      },
    },
  );
};

export const mcpToolChecks: Partial<Record<CatalogId, Check>> = {
  'mcp-instructions': mcpInstructions,
  'mcp-tool-disambiguation': mcpToolDisambiguation,
  'mcp-output-schema': mcpOutputSchema,
  'mcp-apps-checkout-view': mcpAppsCheckoutView,
};

/** A description this long or longer communicates, as the method asks of a product server. */
export const DESCRIPTION_MINIMUM = 20;

export const mcpToolDescriptions: Check = ({ bundle }) => {
  const id = 'mcp-tool-descriptions';
  const got = graded(bundle, id);
  if ('done' in got) return got.done;
  // Docs servers need 30 characters: the method does not publish how it
  // tells a docs server, so every server is held to the product bar. Its
  // cap by "description depth" is not applied either: how it reads depth
  // from a description is not published.
  return leastOf(
    got.servers.map((s) => {
      const all = tools(s);
      const short = all.filter(
        (t) =>
          typeof t.description !== 'string' ||
          t.description.trim().length < DESCRIPTION_MINIMUM,
      );
      const details = {
        tools: all.length,
        short: short.length,
        name: typeof short[0]?.name === 'string' ? short[0].name : '',
      };
      if (!short.length)
        return judged(id, PASSED, 'mcp.descriptions', [s.o], { details });
      if (short.length === all.length)
        return judged(id, FAILED, 'mcp.descriptions_short', [s.o], {
          details,
        });
      // Some tools described, some not: how the method scores that share is
      // not published.
      return judged(id, COULDNT_CHECK, 'method.unpublished', [s.o], {
        details,
      });
    }),
  );
};

/** Keywords that give a property a type: its `type`, or a value or schema list. */
const TYPING = ['type', 'enum', 'const', 'anyOf', 'oneOf', 'allOf', '$ref'];

/**
 * A tool's parameters, as the share described and the share typed: every
 * property of its input schema, and the properties of the objects those
 * hold (directly or as array items). A tool that takes none is fully
 * documented, as the method counts it.
 */
function parameterShares(tool: Json): { described: number; typed: number } {
  const found: Json[] = [];
  const pending: unknown[] = [tool.inputSchema];
  while (pending.length) {
    const schema = pending.pop();
    if (!object(schema)) continue;
    if (object(schema.properties))
      for (const p of Object.values(schema.properties))
        if (object(p)) {
          found.push(p);
          pending.push(p);
        }
    if (object(schema.items)) pending.push(schema.items);
  }
  if (!found.length) return { described: 1, typed: 1 };
  return {
    described:
      found.filter(
        (p) => typeof p.description === 'string' && p.description.trim(),
      ).length / found.length,
    typed:
      found.filter((p) => TYPING.some((k) => Object.hasOwn(p, k))).length /
      found.length,
  };
}

/** Whether a tool's input schema takes any parameter. */
function takesParameters(tool: Json): boolean {
  const schema = tool.inputSchema;
  return (
    object(schema) &&
    object(schema.properties) &&
    Object.keys(schema.properties).length > 0
  );
}

export const mcpParamSchemas: Check = ({ bundle }) => {
  const id = 'mcp-param-schemas';
  const got = graded(bundle, id);
  if ('done' in got) return got.done;
  // Docs servers pass on properties alone: the method does not publish how
  // it tells a docs server, so every server is held to the product bar.
  return leastOf(
    got.servers.map((s) => {
      const all = tools(s);
      const withRequired = all.filter(
        (t) =>
          object(t.inputSchema) &&
          Array.isArray(t.inputSchema.required) &&
          t.inputSchema.required.length > 0,
      ).length;
      const noParameters = all.filter((t) => !takesParameters(t)).length;
      // A product server needs required[] for full credit; the method's
      // results pass a server where only some tools declare it and publish
      // no score for one where none does.
      if (!withRequired && noParameters < all.length)
        return judged(id, COULDNT_CHECK, 'method.unpublished', [s.o], {
          details: { tools: all.length },
        });
      // The cap: the mean of the share of parameters described and the
      // share typed, each averaged over tools (75% described and 100%
      // typed grade 88 of 100: 2.63 of 3).
      const shares = all.map(parameterShares);
      const mean = (
        pick: (x: { described: number; typed: number }) => number,
      ) => shares.reduce((a, x) => a + pick(x), 0) / shares.length;
      const described = mean((x) => x.described);
      const typed = mean((x) => x.typed);
      const grade = (described + typed) / 2;
      const earned = Math.round(grade * 3 * 100) / 100;
      const details = {
        tools: all.length,
        required: withRequired,
        described: Math.round(described * 100),
        typed: Math.round(typed * 100),
      };
      return judged(
        id,
        earned >= 3 ? PASSED : earned > 0 ? warning(earned) : FAILED,
        'mcp.parameters_documented',
        [s.o],
        { details },
      );
    }),
  );
};

/** Tool-list tokens per tool that still earn full credit in Agentrail's scoring model. */
export const TOKENS_PER_TOOL = 400;

/**
 * A tool list's token cost: its JSON's characters over four, the usual
 * estimate. It came within 4% of the reference token counts the scoring
 * model was calibrated on (2026-11), closer than the cl100k and o200k
 * encodings, so no tokenizer package is added.
 */
function toolListTokens(list: readonly Json[]): number {
  return Math.round(JSON.stringify(list).length / 4);
}

/**
 * The grade the token cost leaves: full up to 400 tokens a tool, then a
 * point of the hundred lost per 16 tokens more. The 400 and the slope are
 * calibrated on reference results (460 tokens a tool → 2.88 of 3, 644 →
 * 2.55, 1,144 → 1.59).
 */
function tokenGrade(perTool: number): number {
  return Math.min(
    100,
    Math.max(0, Math.round(100 - (perTool - TOKENS_PER_TOOL) / 16)),
  );
}

/**
 * Whether an output schema compiles as a client would: a valid schema whose
 * every `#/...` reference points inside it, and none to another document,
 * which clients do not fetch. Read as data, never compiled.
 */
function outputSchemaCompiles(schema: unknown): boolean {
  if (!object(schema) || !metaSchemaValid(schema)) return false;
  const pending: unknown[] = [schema];
  while (pending.length) {
    const node = pending.pop();
    if (Array.isArray(node)) pending.push(...(node as unknown[]));
    if (!object(node)) continue;
    const ref = node.$ref;
    if (typeof ref === 'string') {
      if (ref.startsWith('#/') && resolve(schema, node) === node) return false;
      if (/^[a-z][a-z0-9+.-]*:/iu.test(ref)) return false;
    }
    for (const [key, value] of Object.entries(node))
      // Values, not schemas: their objects are data.
      if (!['enum', 'const', 'default', 'examples'].includes(key))
        pending.push(value);
  }
  return true;
}

export const mcpToolListing: Check = ({ bundle }) => {
  const id = 'mcp-tool-listing';
  const got = graded(bundle, id);
  if ('done' in got) return got.done;
  // Docs servers grade on focus (1-3 tools): the method does not publish how
  // it tells a docs server, so every server is graded on breadth.
  return leastOf(
    got.servers.map((s) => {
      const all = tools(s);
      // One or two tools pass when they follow the code-mode dispatcher
      // pattern, which the method does not define.
      if (all.length < 3)
        return judged(id, COULDNT_CHECK, 'method.unpublished', [s.o], {
          details: { tools: all.length },
        });
      const broken = all.find(
        (t) =>
          t.outputSchema !== undefined && !outputSchemaCompiles(t.outputSchema),
      );
      const tokens = toolListTokens(all);
      const perTool = Math.round(tokens / all.length);
      const byTokens = (3 * tokenGrade(tokens / all.length)) / 100;
      const earned = Math.round(Math.min(broken ? 1 : 3, byTokens) * 100) / 100;
      const details = {
        tools: all.length,
        tokens,
        perTool,
        name: typeof broken?.name === 'string' ? broken.name : '',
      };
      return judged(
        id,
        earned >= 3 ? PASSED : earned > 0 ? warning(earned) : FAILED,
        broken ? 'mcp.output_schema_broken' : 'mcp.tool_list',
        [s.o],
        { details },
      );
    }),
  );
};

/**
 * The checks the method publishes a rule for that were couldn't-check
 * (unpublished.ts): the lead registers them and removes them there.
 */
export const mcpListingChecks: Partial<Record<CatalogId, Check>> = {
  'mcp-tool-descriptions': mcpToolDescriptions,
  'mcp-param-schemas': mcpParamSchemas,
  'mcp-tool-listing': mcpToolListing,
};
