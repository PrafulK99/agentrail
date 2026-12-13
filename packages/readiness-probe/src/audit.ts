import { isIP } from 'node:net';
import {
  isDnsQueryName,
  type Observation,
  type Surface,
} from '@agentrail/readiness-contracts';
import { CrawlSession, type RenderPage } from './crawl.js';
import { collectDns } from './dns-client.js';
import { companyMcpAddresses } from './http-client.js';
import { canonicalHttpUrl } from '@agentrail/agent-readiness';
import { collectMetadata } from './protocols/graphql.js';
import { collectMetadataGraph } from './protocols/metadata-graph.js';
import { collectProbes } from './probes.js';
import { captured, type CollectionContext } from './types.js';

/** The crawl records every entry page, fetched or not; a missing one is a bug. */
class EntryNotRecordedError extends Error {
  constructor(address: string) {
    super(`the entry page ${address} was not recorded`);
    this.name = 'EntryNotRecordedError';
  }
}

/**
 * Four stages, so a short budget still yields the essentials: (1) robots.txt,
 * the entry pages plain, in Chrome, as each agent, as Markdown and in agent
 * mode, and each entry address's MCP handshake; (2) DNS-AID, the root files
 * agents read and the metadata crawl; (3) the read-only probes, which call
 * what those found; (4) every other page in scope.
 */
export async function collectAudit(
  surfaces: readonly Surface[],
  context: CollectionContext,
  render?: RenderPage,
): Promise<readonly Observation[]> {
  const crawler = new CrawlSession(surfaces, context, render);
  const essential = await crawler.collectEssentials();
  context.stage('mcp');
  // Every entry address is asked for an MCP handshake, whatever it serves:
  // the engine decides from the answer what the address is.
  const handshakes: Observation[] = [];
  const asked = new Set<string>();
  for (const surface of surfaces) {
    const address = canonicalHttpUrl(surface.url);
    const entry = essential.find(
      (o) => o.kind === 'http' && canonicalHttpUrl(o.requestedUrl) === address,
    );
    if (!entry) throw new EntryNotRecordedError(address);
    handshakes.push(
      captured(
        context,
        await collectMetadata(
          {
            operation: 'mcp.runtime',
            url: address,
            surfaceIds: [surface.id],
            sourceObservationId: entry.id,
            contextUrl: address,
            expectedIdentifier: null,
            advertised: false,
          },
          context,
        ),
      ),
    );
    // The company's own MCP addresses beside it are asked too, once each:
    // a server there that asks for sign-in is still an MCP server.
    for (const url of companyMcpAddresses(address)) {
      if (asked.has(url)) continue;
      asked.add(url);
      handshakes.push(
        captured(
          context,
          await collectMetadata(
            {
              operation: 'mcp.runtime',
              url,
              surfaceIds: [surface.id],
              sourceObservationId: entry.id,
              contextUrl: address,
              expectedIdentifier: null,
              advertised: false,
            },
            context,
          ),
        ),
      );
    }
  }
  context.stage('dns');
  const dns: Observation[] = [];
  for (const surface of surfaces) {
    const hostname = new URL(surface.url).hostname.replace(/^\[|\]$/g, '');
    if (isIP(hostname)) continue;
    const name = `_agent._tcp.${hostname}`;
    // A hostname too long to prefix has no DNS-AID name to ask for; the
    // DNS-AID check then says it was not observed.
    if (!isDnsQueryName(name)) continue;
    const observation = await collectDns(name, ['SVCB', 'TXT'], context);
    dns.push(captured(context, { ...observation, surfaceIds: [surface.id] }));
  }
  context.stage('agent_files');
  const rootFiles = await crawler.collectRootFiles();
  const sentProbes = new Set<string>();
  context.stage('api_descriptions');
  const graph = await collectMetadataGraph(
    [...essential, ...handshakes, ...dns, ...rootFiles],
    context,
    {
      surfaceUrls: surfaces.map((surface) => surface.url),
      stages: [
        // The probes call what the metadata found, before the crawl can
        // spend the budget; a resource_metadata hint a probe gets back is
        // followed like any metadata link.
        (soFar) => {
          context.stage('probes');
          return collectProbes(soFar, surfaces, context, sentProbes);
        },
        // What that hint led to is probed too (the sign-in endpoints its
        // metadata advertises); nothing already sent is sent again.
        (soFar) => collectProbes(soFar, surfaces, context, sentProbes),
        // Each page's links are read as the page is kept, inside the budget.
        (_soFar, seed) => {
          context.stage('pages');
          return crawler.collectRemaining(seed);
        },
      ],
    },
  );
  return graph.observations;
}
