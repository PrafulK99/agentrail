import { mainProductKey } from '@agentrail/contracts';
import type { z } from 'zod';

import { plainTextLines } from '../../../domain/plain-text.js';
import { locateQuote } from '../../../domain/quote.js';
import {
  CLI_COMMAND_ANSWER_SCHEMA,
  CLI_COMMAND_OUTPUT_SCHEMA,
  CLI_COMMAND_QUESTION,
} from '../../../prompts/brand-vaults/cli-command.js';
import type {
  CompanyContext,
  EntityRef,
  Excerpt,
  Finding,
} from './candidate.js';
import type { HeldKey } from './gaps.js';

/**
 * The one per-document question left: the commands a CLI's `--help` output lists, each quoting the output.
 * The company's own pages are no longer asked question by question: the
 * list questions read its lists once (lists.ts, research redesign
 * 2026-11-08). Code checks every excerpt (`locateQuote`, domain/quote.ts); a
 * value whose excerpt isn't found is rejected, `excerpt_not_found`, by the
 * verifier.
 */

/** What an answer is read against: the company and the output it quoted. */
export interface ExtractionContext {
  readonly company: CompanyContext;
  /** The page the answer read, for a claim's place. */
  readonly pageUrl: string;
  /** The page's text, which a documented step's check is looked for in. */
  readonly pageText: string;
}

export interface ExtractedFinding {
  readonly finding: Finding;
  readonly excerpt: string;
}

interface Question<Id extends string, Schema extends z.ZodType> {
  readonly id: Id;
  readonly version: number;
  readonly model: string;
  readonly question: string;
  readonly answerSchema: Schema;
  readonly outputSchema: Readonly<Record<string, unknown>>;
  /** The document kinds the question is asked of. */
  readonly kinds: ReadonlySet<string>;
  readonly findings: (
    answer: z.infer<Schema>,
    context: ExtractionContext,
  ) => ExtractedFinding[];
}

export function companyRef(company: CompanyContext): EntityRef {
  return { kind: 'company', key: company.domain };
}

/**
 * The company's one access path (decided 2026-11-07): every page's steps and
 * key location are facts of it, so a sign-up footer on eight pages is one
 * path with eight sources, not eight paths. Keyed by the company's domain.
 */
export function accessPathRef(company: CompanyContext): EntityRef {
  return { kind: 'access_path', key: company.domain };
}

/**
 * The company's name as a product key: where an OpenAPI or MCP reader, or a
 * provider's answer, files what it found when it can't tell which product
 * it belongs to. The company is never a product: decide moves such a
 * job to the run's top product (`withNamedJobProducts`) and the verifier
 * rejects the product itself (`named_as_company`).
 */
export function mainProductRef(company: CompanyContext): EntityRef {
  return { kind: 'product', key: mainProductKey(company.name) };
}

/**
 * An alias's scope by code. A
 * one-word alias is read as possibly a common word; a longer one names the
 * product.
 */
export function aliasScope(text: string): 'product' | 'ambiguous' {
  return /\s/.test(text.trim()) ? 'product' : 'ambiguous';
}

function question<Id extends string, Schema extends z.ZodType>(
  prompt: {
    readonly id: Id;
    readonly version: number;
    readonly model: string;
    readonly question: string;
  },
  answerSchema: Schema,
  outputSchema: Readonly<Record<string, unknown>>,
  findings: Question<Id, Schema>['findings'],
  kinds: ReadonlySet<string>,
): Question<Id, Schema> {
  return { ...prompt, answerSchema, outputSchema, kinds, findings };
}

const QUESTIONS = [
  // Asked of a CLI's `--help` outputs, which an install probe kept.
  question(
    CLI_COMMAND_QUESTION,
    CLI_COMMAND_ANSWER_SCHEMA,
    CLI_COMMAND_OUTPUT_SCHEMA,
    (answer, context) => {
      const cli = helpCli(context.pageUrl);
      return answer.values.map(({ command, excerpt }) => ({
        finding: {
          entity: cli,
          attribute: 'cli_command',
          value: { command },
          link: null,
        },
        excerpt,
      }));
    },
    new Set(['cli_help']),
  ),
] as const;

/** Thrown for a `cli_help` document whose address is not a probe's. */
export class HelpAddressError extends Error {
  override readonly name = 'HelpAddressError';
}

/**
 * The CLI a `--help` output belongs to, from its address
 * `cli+npm://<package>@<version>/…/--help` (database design 5.3): keyed
 * `npm:<package>`, as the registry reader keys it.
 */
function helpCli(pageUrl: string): EntityRef {
  const pkg = /^cli\+npm:\/\/(.+?)@[^@/]+\//u.exec(pageUrl)?.[1];
  if (pkg === undefined)
    throw new HelpAddressError(`not a probe's help address: ${pageUrl}`);
  return { kind: 'cli', key: `npm:${pkg}` };
}

export type ExtractionQuestion = (typeof QUESTIONS)[number];
export type ExtractionPoint = ExtractionQuestion['id'];

export const EXTRACTION_QUESTIONS: readonly ExtractionQuestion[] = QUESTIONS;

/** The most questions any one document is asked: a page's, not the help's. */
export const MOST_QUESTIONS_PER_DOCUMENT = Math.max(
  ...[...new Set(QUESTIONS.flatMap((entry) => [...entry.kinds]))].map(
    (kind) => QUESTIONS.filter((entry) => entry.kinds.has(kind)).length,
  ),
);

/**
 * What each question's findings state, as the decider weighs a model source:
 * a page asked a question checked these facts on that page. Typed over the
 * questions' ids, so a question added without its row does not compile.
 */
export const POINT_STATES: Readonly<
  Record<ExtractionPoint, readonly HeldKey[]>
> = {
  'cli-command': ['cli:cli_command'],
};

export function extractionQuestion(
  point: string,
): ExtractionQuestion | undefined {
  return QUESTIONS.find((entry) => entry.id === point);
}

/**
 * Whether a captured document is one the extraction question reads: a
 * `--help` output of the company's CLI, which an install probe kept. The
 * company's own pages are read by the list questions instead (lists.ts), and
 * exact formats by code.
 */
export function isExtractable(document: { readonly kind: string }): boolean {
  return document.kind === 'cli_help';
}

/**
 * The excerpt check: the quote is found in the page, both read as the text a
 * person reads (`plainTextLines`: a link without its address, a table
 * without its bars), with judging's normalisation. The page is
 * Markdown, and a model copies the words it reads there, with or without
 * the Markdown around them: Buildrunner's homepage line
 * `[Documentation How to use Buildrunner](https://docs.build.example.com/)` holds
 * the quote "Documentation How to use Buildrunner", and the same line quoted
 * whole is still found.
 *
 * A quote found in the page's raw lines also counts (the design's rule for
 * a quote the plain text loses): a link's address quoted alone
 * (`https://docs.build.example.com/`, as a step's URL is), whose address the
 * plain text drops, and code copied verbatim that the quote's own parse
 * would read as Markdown (`__init__`, a curl line ending in `\`).
 */
export function checkExcerpt(pageText: string, excerpt: string): Excerpt {
  const raw = pageText.split('\n').map((text, seq) => ({ seq, text }));
  if (locateQuote(excerpt, raw) !== undefined)
    return { text: excerpt, located: true };
  const lines = plainTextLines(pageText).map((text, seq) => ({ seq, text }));
  const quote = plainTextLines(excerpt).join('\n');
  return { text: excerpt, located: locateQuote(quote, lines) !== undefined };
}

/**
 * An answer's findings with their checked excerpts. The answer is parsed with
 * the question's schema; one that does not parse throws, as a model answer
 * outside its closed schema is a fault, not a finding.
 */
export function answerFindings(input: {
  readonly point: ExtractionPoint;
  readonly answer: unknown;
  readonly pageText: string;
  readonly context: Omit<ExtractionContext, 'pageText'>;
}): { finding: Finding; excerpt: Excerpt }[] {
  const [entry] = QUESTIONS;
  // Each entry's schema and mapper agree by construction; the union is
  // narrowed by parsing with the entry's own schema.
  const parsed: unknown = entry.answerSchema.parse(input.answer);
  const found = (
    entry.findings as (
      answer: unknown,
      context: ExtractionContext,
    ) => ExtractedFinding[]
  )(parsed, { ...input.context, pageText: input.pageText });
  return found.map(({ finding, excerpt }) => ({
    finding,
    excerpt: checkExcerpt(input.pageText, excerpt),
  }));
}
