// Keeps README.md's "What it checks" table true to the check catalog.
//
//   pnpm check:catalog-docs           fails when the README block drifts
//   pnpm check:catalog-docs --write   rewrites the block from the catalog
//
// It reads `checkCatalog` and `LAYER_WEIGHTS` straight from
// packages/agent-readiness/src/catalog.ts (Node strips its types; nothing needs a
// build) and regenerates everything between the readiness-counts markers:
// the totals, each layer's scored and emerging counts and weight, and the
// example checks, named as the catalog names them. An example that moved to
// another layer or left the catalog fails the check.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import {
  LAYER_WEIGHTS,
  checkCatalog,
} from '../packages/agent-readiness/src/catalog.ts';

const README = new URL('../README.md', import.meta.url);
const START = '<!-- readiness-counts:start -->';
const END = '<!-- readiness-counts:end -->';

type Layer = keyof typeof LAYER_WEIGHTS;

/** The layers in the order the README lists them, with example checks. */
export const LAYERS: readonly {
  readonly id: Layer;
  readonly title: string;
  readonly examples: readonly string[];
  readonly code: readonly string[];
}[] = [
  {
    id: 'discovery',
    title: 'Discovery',
    examples: [
      'ard-catalog',
      'robots-ai-policy-quality',
      'noindex-directives',
      'mcp-registry-listed',
      'wikipedia-presence',
    ],
    code: ['agent-interfaces', 'foundations', 'lookups'],
  },
  {
    id: 'access',
    title: 'Access',
    examples: [
      'sitemap',
      'llms-txt-exists',
      'content-no-js',
      'bot-detection',
      'json-ld',
      'openapi-spec',
      'markdown-negotiation',
    ],
    code: ['foundations', 'pages', 'api-auth'],
  },
  {
    id: 'usability',
    title: 'Usability',
    examples: [
      'mcp-server',
      'mcp-tool-descriptions',
      'mcp-oauth-metadata',
      'oauth-support',
      'json-error-responses',
      'pagination-shape',
      'webmcp',
    ],
    code: ['agent-interfaces', 'api-auth', 'pages'],
  },
  {
    id: 'payments',
    title: 'Payments',
    examples: ['x402-support', 'ucp-support', 'acp-support'],
    code: ['discovery-commerce'],
  },
];

export class CatalogDocsError extends Error {
  override readonly name = 'CatalogDocsError';
}

/** The README block the catalog makes, markers included. */
export function catalogBlock(): string {
  const byId = new Map<string, (typeof checkCatalog)[number]>(
    checkCatalog.map((entry) => [entry.id, entry]),
  );
  const listed = new Set(LAYERS.map((layer) => layer.id));
  for (const id of Object.keys(LAYER_WEIGHTS))
    if (!listed.has(id as Layer))
      throw new CatalogDocsError(`layer ${id} is not in the README table`);
  const scored = checkCatalog.filter((entry) => entry.label === null).length;
  const rows = LAYERS.map((layer) => {
    const inLayer = checkCatalog.filter((entry) => entry.layer === layer.id);
    const scoredHere = inLayer.filter((entry) => entry.label === null).length;
    const examples = layer.examples.map((id) => {
      const entry = byId.get(id);
      if (entry === undefined)
        throw new CatalogDocsError(`example ${id} is not in the catalog`);
      if (entry.layer !== layer.id)
        throw new CatalogDocsError(
          `example ${id} is in ${entry.layer}, not ${layer.id}`,
        );
      return `${entry.name} (\`${id}\`)`;
    });
    const code = layer.code
      .map(
        (family) =>
          `[\`${family}/\`](./packages/agent-readiness/src/checks/${family}/)`,
      )
      .join(', ');
    return `| **${layer.title} (${String(scoredHere)} + ${String(inLayer.length - scoredHere)})** | ${String(LAYER_WEIGHTS[layer.id])} | ${examples.join(', ')} | ${code} |`;
  });
  return [
    START,
    '',
    `**${String(checkCatalog.length)} checks · ${String(LAYERS.length)} layers · ${String(scored)} scored, ${String(checkCatalog.length - scored)} emerging** (emerging checks run and are shown, never scored).`,
    '',
    '| Layer (scored + emerging) | Weight | Examples | Code |',
    '| :-- | --: | :-- | :-- |',
    ...rows,
    '',
    END,
  ].join('\n');
}

/** README.md with its block replaced by `block`. */
export function withBlock(readme: string, block: string): string {
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  if (start === -1 || end === -1 || end < start)
    throw new CatalogDocsError(
      `README.md has no ${START} … ${END} block to check`,
    );
  return readme.slice(0, start) + block + readme.slice(end + END.length);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { write: { type: 'boolean', default: false } },
  });
  const readme = readFileSync(README, 'utf8');
  const expected = withBlock(readme, catalogBlock());
  if (expected === readme) {
    console.log(
      `README.md matches the catalog (${String(checkCatalog.length)} checks).`,
    );
  } else if (values.write) {
    writeFileSync(README, expected);
    console.log('README.md: rewrote the readiness-counts block.');
  } else {
    console.error(
      'README.md does not match packages/agent-readiness/src/catalog.ts. Run pnpm check:catalog-docs --write and commit the result.',
    );
    process.exitCode = 1;
  }
}
