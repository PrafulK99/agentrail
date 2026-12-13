import type { EntityRef, Finding } from '../candidate.js';
import type { ExactReader } from './index.js';
import { describedTools } from './mcp-card.js';
import {
  companyRef,
  EMPTY_OUTPUT,
  isRecord,
  parseJsonDocument,
  stringField,
} from './parse.js';

/**
 * A remote MCP server as the collector read it without credentials: its
 * `initialize` (or `server/discover`) and list results, kept as one JSON
 * array of `{ method, result }`.
 * The server is keyed by the URL asked for, the card's remote URL. Only the
 * company's own card queues a server, so it is the company's wherever it is
 * hosted (Mailer's card names mcp.mailer.example; another's could name a host on
 * another domain). A server that asks for sign-in is a login wall and never
 * reaches a reader.
 */
export const mcpServerReader: ExactReader = {
  name: 'mcp-server',
  origin: 'file',
  accepts(document) {
    return document.kind === 'mcp_server';
  },
  read(document, context) {
    const results = parseJsonDocument(
      'mcp-server',
      document.url,
      document.text,
    );
    if (!Array.isArray(results)) return EMPTY_OUTPUT;
    const entity: EntityRef = { kind: 'mcp_server', key: document.url };
    const findings: Finding[] = [
      { entity, attribute: 'belongs_to', value: {}, link: companyRef(context) },
    ];
    const tools: unknown[] = [];
    for (const entry of results) {
      if (!isRecord(entry) || !isRecord(entry.result)) continue;
      const { method, result } = entry;
      if (method === 'initialize' || method === 'server/discover') {
        const name = isRecord(result.serverInfo)
          ? stringField(result.serverInfo, 'name')
          : null;
        if (name !== null)
          findings.push({
            entity,
            attribute: 'server_name',
            value: { name },
            link: null,
          });
      }
      const listed: unknown = result.tools;
      if (method === 'tools/list' && Array.isArray(listed))
        tools.push(...(listed as readonly unknown[]));
    }
    const described = describedTools(tools);
    for (const { name } of described)
      findings.push({
        entity,
        attribute: 'tool_name',
        value: { name },
        link: null,
      });
    return { findings, urls: [], packages: [] };
  },
};
