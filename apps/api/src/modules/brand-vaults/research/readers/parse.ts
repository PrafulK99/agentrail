import { parseDocument } from 'yaml';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import { hostOf } from '@agentrail/contracts/site';

import {
  type CompanyContext,
  type EntityRef,
  type Finding,
  type ReadDocument,
  type ReaderOutput,
} from '../candidate.js';

/**
 * A document a reader accepted is not in the reader's format. The capture
 * said it was (by its URL or kind), so this is a finding about the document,
 * named so the run's log says which reader and which URL.
 */
export class ReaderParseError extends Error {
  override readonly name = 'ReaderParseError';
}

/** The document's JSON; a document that isn't JSON throws `ReaderParseError`. */
export function parseJsonDocument(
  reader: string,
  url: string,
  text: string,
): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    if (error instanceof SyntaxError)
      throw new ReaderParseError(
        `Reading ${url} as ${reader} failed: it is not JSON`,
        { cause: error },
      );
    throw error;
  }
}

/**
 * The document's YAML; a document that isn't YAML throws `ReaderParseError`.
 * A syntax error stays on the parsed document, and an alias the document
 * never anchored, or one repeated past the library's limit, throws
 * `ReferenceError` while it is turned into values.
 */
export function parseYamlDocument(
  reader: string,
  url: string,
  text: string,
): unknown {
  const document = parseDocument(text);
  const [error] = document.errors;
  if (error !== undefined)
    throw new ReaderParseError(
      `Reading ${url} as ${reader} failed: it is not YAML`,
      { cause: error },
    );
  try {
    return document.toJS() as unknown;
  } catch (error: unknown) {
    if (error instanceof ReferenceError)
      throw new ReaderParseError(
        `Reading ${url} as ${reader} failed: its YAML aliases do not resolve`,
        { cause: error },
      );
    throw error;
  }
}

export const EMPTY_OUTPUT: ReaderOutput = {
  findings: [],
  urls: [],
  packages: [],
};

export function companyRef(context: CompanyContext): EntityRef {
  return { kind: 'company', key: context.domain };
}

/**
 * The company's own file: one on its own domain, or one read through its
 * GitHub connection. What such a file
 * describes belongs to the company; a file anywhere else names no
 * owner, so the reader states none.
 */
export function isCompanyFile(
  document: ReadDocument,
  context: CompanyContext,
): boolean {
  return (
    document.source === 'private' ||
    registrableDomain(document.finalUrl, { privateSuffixes: true }) ===
      context.domain
  );
}

/** The company as the owner of `entity`, when the document is the company's own file. */
export function companyOwner(
  entity: EntityRef,
  document: ReadDocument,
  context: CompanyContext,
): Finding[] {
  return isCompanyFile(document, context)
    ? [
        {
          entity,
          attribute: 'belongs_to',
          value: {},
          link: companyRef(context),
        },
      ]
    : [];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function stringField(
  record: Record<string, unknown>,
  key: string,
): string | null {
  const value = record[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** The URL's path, or null when it isn't an absolute URL. */
export function urlPath(url: string): string | null {
  return URL.canParse(url) ? new URL(url).pathname : null;
}

/** The URL's host (`hostOf`), or null when it isn't an absolute URL. */
export function urlHost(url: string): string | null {
  return URL.canParse(url) ? hostOf(url) : null;
}
