import type { CaptureRequestUrl } from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';

import {
  type CompanyContext,
  type EntityRef,
  type Finding,
} from '../candidate.js';
import { linkKind } from '../discover.js';
import type { ExactReader } from './index.js';
import {
  companyOwner,
  EMPTY_OUTPUT,
  isCompanyFile,
  isRecord,
  parseJsonDocument,
  stringField,
  urlPath,
} from './parse.js';

const CARD_PATHS = new Set([
  '/.well-known/mcp/server-card.json',
  '/.well-known/mcp.json',
]);

/**
 * An MCP server card. The cards published today come in several shapes: a top
 * `url` and `transport`, a `remote` object, a `transport` object with its
 * `endpoint`, the registry's `remotes` list, or a `servers` list of servers
 * each with its own `url`, `transport`, `description` and `serverCard`
 * (agentrail.co's `/.well-known/mcp.json`). Each remote is one MCP server
 * entity, keyed by its URL. A card that is the company's own file makes
 * each server it names the company's, and each server's card it links to on
 * the company's domain is read next.
 *
 * A server whose card or description says it is not the product
 * (`NOT_THE_PRODUCT`) is still the company's server, but its tools are never
 * the product's capabilities: no tool is filed as one and its own tools are
 * not asked for, and it is told to discovery (`notProductServers`), so no
 * other card's remote of it is asked either. agentrail.co's
 * `/.well-known/mcp/server-card.json` is its newsletter server
 * (`co.agentrail/waitlist`), which `mcp.json` says is "not the product";
 * until 2026-11-09 its join_waitlist and three other tools were filed as the
 * top product's capabilities.
 */
export const mcpCardReader: ExactReader = {
  name: 'mcp-card',
  origin: 'file',
  accepts(document) {
    return (
      document.kind === 'mcp_card' ||
      CARD_PATHS.has(urlPath(document.url) ?? '')
    );
  },
  read(document, context) {
    const card = parseJsonDocument('mcp-card', document.url, document.text);
    if (!isRecord(card)) return EMPTY_OUTPUT;
    const remotes = remotesOf(card);
    const serverInfo = isRecord(card.serverInfo) ? card.serverInfo : {};
    const serverName =
      stringField(serverInfo, 'name') ?? stringField(card, 'name');
    const oauth = signsInWithOauth(card);
    const tools = Array.isArray(card.tools) ? card.tools : [];
    const described = describedTools(tools);
    const toolNames = described.map(({ name }) => name);
    const owned = isCompanyFile(document, context);

    const findings: Finding[] = [];
    for (const remote of remotes) {
      const entity: EntityRef = { kind: 'mcp_server', key: remote.url };
      findings.push(
        {
          entity,
          attribute: 'transport',
          value: {
            kind: 'remote',
            transport: remote.transport,
            url: remote.url,
          },
          link: null,
        },
        ...companyOwner(entity, document, context),
      );
      if (serverName !== null)
        findings.push({
          entity,
          attribute: 'server_name',
          value: { name: serverName },
          link: null,
        });
      if (oauth)
        findings.push({
          entity,
          attribute: 'sign_in',
          value: { method: 'oauth' },
          link: null,
        });
      for (const name of toolNames)
        findings.push({
          entity,
          attribute: 'tool_name',
          value: { name },
          link: null,
        });
    }

    return {
      findings,
      urls: cardUrls(card, remotes, {
        owned,
        listsTools: toolNames.length > 0,
        context,
      }),
      packages: [],
      notProductServers: remotes.flatMap(({ url, product }) =>
        product ? [] : [url],
      ),
    };
  },
};

/**
 * What the company's own card points at next: each product remote's own
 * tools when the card lists none, its documentation on the company's
 * domain, and each product server's own card there.
 */
function cardUrls(
  card: Record<string, unknown>,
  remotes: readonly Remote[],
  input: {
    readonly owned: boolean;
    readonly listsTools: boolean;
    readonly context: CompanyContext;
  },
): CaptureRequestUrl[] {
  const { domain } = input.context;
  const products = input.owned ? remotes.filter(({ product }) => product) : [];
  const urls: CaptureRequestUrl[] = input.listsTools
    ? []
    : serverReads(products);
  for (const key of ['documentation', 'documentationUrl', 'websiteUrl']) {
    const link = stringField(card, key);
    if (
      link !== null &&
      registrableDomain(link, { privateSuffixes: true }) === domain
    )
      urls.push({ url: link, kind: linkKind(link) });
  }
  for (const { serverCard } of products)
    if (
      serverCard !== null &&
      registrableDomain(serverCard, { privateSuffixes: true }) === domain
    )
      urls.push({ url: serverCard, kind: 'mcp_card' });
  return urls;
}

/**
 * A card or a server's description that says the server is not the
 * product: "This site's newsletter server, not the product: …"
 * (agentrail.co's `mcp.json`, captured 2026-11-09).
 */
const NOT_THE_PRODUCT = /\bnot (?:the|our) product\b/i;

/**
 * The company's own card that lists no tools: each remote's own `initialize`
 * and `tools/list` say them, read without credentials. Only the
 * company's card queues one, so the server read is the company's wherever it
 * is hosted.
 */
function serverReads(remotes: readonly { url: string }[]): CaptureRequestUrl[] {
  return remotes.map(({ url }) => ({ url, kind: 'mcp_server' }));
}

interface Remote {
  readonly url: string;
  readonly transport: string;
  /** False when the card or the server's own description says it is not the product. */
  readonly product: boolean;
  /** The server's own card, from a `servers` entry. */
  readonly serverCard: string | null;
}

function remotesOf(card: Record<string, unknown>): Remote[] {
  const cardProduct = !NOT_THE_PRODUCT.test(
    stringField(card, 'description') ?? '',
  );
  const out: Remote[] = [];
  const add = (url: string | null, transport: string | null) => {
    if (url !== null && transport !== null && URL.canParse(url))
      out.push({ url, transport, product: cardProduct, serverCard: null });
  };
  if (typeof card.transport === 'string')
    add(stringField(card, 'url'), card.transport);
  if (isRecord(card.transport))
    add(
      stringField(card.transport, 'endpoint') ??
        stringField(card.transport, 'url'),
      stringField(card.transport, 'type'),
    );
  if (isRecord(card.remote))
    add(
      stringField(card.remote, 'url'),
      stringField(card.remote, 'transport') ?? stringField(card.remote, 'type'),
    );
  if (Array.isArray(card.remotes))
    for (const remote of card.remotes)
      if (isRecord(remote))
        add(stringField(remote, 'url'), stringField(remote, 'type'));
  out.push(...listedServers(card, cardProduct));
  return out.filter(
    (remote, index) => out.findIndex(({ url }) => url === remote.url) === index,
  );
}

/** The servers of a `servers` list, each with its own description and card. */
function listedServers(
  card: Record<string, unknown>,
  cardProduct: boolean,
): Remote[] {
  const servers: unknown[] = Array.isArray(card.servers) ? card.servers : [];
  return servers.flatMap((server) => {
    if (!isRecord(server)) return [];
    const url = stringField(server, 'url');
    const transport = stringField(server, 'transport');
    const serverCard = stringField(server, 'serverCard');
    return url !== null && transport !== null && URL.canParse(url)
      ? [
          {
            url,
            transport,
            product:
              cardProduct &&
              !NOT_THE_PRODUCT.test(stringField(server, 'description') ?? ''),
            serverCard:
              serverCard !== null && URL.canParse(serverCard)
                ? serverCard
                : null,
          },
        ]
      : [];
  });
}

/** The card names OAuth as its sign-in: `authentication.type` or one of its `schemes`. */
function signsInWithOauth(card: Record<string, unknown>): boolean {
  const remote = isRecord(card.remote) ? card.remote : {};
  const auth = isRecord(card.authentication)
    ? card.authentication
    : isRecord(remote.authentication)
      ? remote.authentication
      : null;
  if (auth === null) return false;
  const type = stringField(auth, 'type');
  const schemes = Array.isArray(auth.schemes) ? auth.schemes : [];
  return (
    (type !== null && /^oauth/i.test(type)) ||
    schemes.some(
      (scheme) => typeof scheme === 'string' && /^oauth/i.test(scheme),
    )
  );
}

/** The card's tools by name, each with its description when it has one. */
export function describedTools(
  tools: readonly unknown[],
): { name: string; description: string | null }[] {
  return tools.flatMap((tool) => {
    if (!isRecord(tool)) return [];
    const name = stringField(tool, 'name');
    return name === null
      ? []
      : [{ name, description: stringField(tool, 'description') }];
  });
}
