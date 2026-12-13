import type {
  CompanyContext,
  ReadDocument,
  ReaderOutput,
} from '../candidate.js';
import { githubManifestReader } from './github-manifest.js';
import { githubLinksReader } from './github-links.js';
import { jsonLdReader } from './json-ld.js';
import { llmsTxtReader } from './llms-txt.js';
import { mcpCardReader } from './mcp-card.js';
import { mcpServerReader } from './mcp-server.js';
import { openapiReader } from './openapi.js';
import { ReaderParseError } from './parse.js';
import { registryReader } from './registry.js';
import { schemastoreReader } from './schemastore.js';
import { signUpFormReader } from './sign-up-form.js';
import { wikidataReader } from './wikidata.js';

/**
 * The exact readers: code that reads a known format, so what it
 * finds needs no model and no excerpt. Each is pure: a document's text in,
 * findings, next-round documents and package records out.
 */
export interface ExactReader {
  readonly name:
    | 'json-ld'
    | 'llms-txt'
    | 'openapi'
    | 'mcp-card'
    | 'mcp-server'
    | 'registry'
    | 'github-manifest'
    | 'github-links'
    | 'sign-up-form'
    | 'wikidata'
    | 'schemastore';
  /** The evidence origin of what it finds. */
  readonly origin: 'file' | 'registry' | 'page';
  accepts(document: ReadDocument): boolean;
  read(document: ReadDocument, context: CompanyContext): ReaderOutput;
}

export const EXACT_READERS: readonly ExactReader[] = [
  jsonLdReader,
  llmsTxtReader,
  openapiReader,
  mcpCardReader,
  mcpServerReader,
  registryReader,
  githubManifestReader,
  githubLinksReader,
  signUpFormReader,
  wikidataReader,
  schemastoreReader,
];

/**
 * Every reader that accepts the document, with what it read. A document that
 * isn't in an accepting reader's format (an HTML page served where an MCP
 * card should be) is unreadable for that reader only: `unparsable` is told,
 * and the other readers and documents go on. Reading the same bytes again
 * would fail the same way, so it is never retried.
 */
export function readDocument(
  document: ReadDocument,
  context: CompanyContext,
  unparsable: (error: ReaderParseError) => void,
): { reader: ExactReader; output: ReaderOutput }[] {
  return EXACT_READERS.filter((reader) => reader.accepts(document)).flatMap(
    (reader) => {
      try {
        return [{ reader, output: reader.read(document, context) }];
      } catch (error: unknown) {
        if (!(error instanceof ReaderParseError)) throw error;
        unparsable(error);
        return [];
      }
    },
  );
}
