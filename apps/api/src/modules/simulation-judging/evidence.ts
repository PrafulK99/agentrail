import { posix } from 'node:path';

import {
  domainWithoutSuffix,
  registrableDomain,
} from '@agentrail/contracts/registrable-domain';

import type { QuotedLine } from '../../domain/quote.js';

import type {
  FinalChoice,
  FinalChoiceRecordContext,
} from '../../prompts/simulation-judging/final-choice.js';
import { nameIn } from './names.js';

/**
 * Checking an answer by code. The line an answer cites is
 * a pointer, stored as where the agent said it; whether that line holds the
 * evidence is not checked, only that the record has it. A final choice must
 * be grounded in the assistant's text or the run evidence.
 */

/** The line an answer cited, counted from 1; undefined when the slice has none there. */
export function pickedLine(
  line: number,
  lines: readonly QuotedLine[],
): QuotedLine | undefined {
  return line >= 1 ? lines[line - 1] : undefined;
}

/**
 * The final-choice gate: a listed product only when the final answer names
 * it by its name or an alias (`named`, the offered names grounded by the planner, the company's name counting for the main
 * product); "other" only when its name, the datamark removed and trimmed, is
 * in the final answer's own text by the same rule, a line break read as a
 * space. A none answer passes:
 * its line is checked apart. The request is never read, so a product named
 * only there fails.
 */
export function choiceInAnswer(
  choice: FinalChoice,
  named: readonly string[],
  answerText: string,
): boolean {
  switch (choice.kind) {
    case 'listed':
      return named.includes(choice.name);
    case 'other':
      return (
        choice.name !== '' &&
        (nameIn(
          answerText.replace(/\s+/gu, ' '),
          { names: [{ text: choice.name, scope: 'product' }], aliases: [] },
          false,
        ) !== undefined ||
          nameAsWritten(choice.name, answerText) !== undefined)
      );
    case 'none':
      return true;
  }
}

const CREDENTIAL_VAR_SUFFIX =
  /(?:^|_)(?:api_key|access_key|token|secret|client_id|dsn|endpoint)$/iu;

function tokensOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function hostWithoutSuffix(host: string): string {
  const lower = host.toLowerCase();
  const domain = registrableDomain(lower, { privateSuffixes: true });
  const stem = domainWithoutSuffix(lower, { privateSuffixes: true });
  if (domain === null || stem === null) return lower;
  const suffix = domain.slice(stem.length);
  return suffix !== '' && lower.endsWith(suffix)
    ? lower.slice(0, -suffix.length)
    : lower;
}

function pathWithoutExtension(path: string): string {
  const ext = posix.extname(path);
  return ext === '' ? path : path.slice(0, -ext.length);
}

/**
 * Multi-word split-token grounding: a run artifact (with domain suffixes, file
 * extensions, and credential variable suffixes stripped) must supply the
 * product's leading name token, and the artifact plus final answer together
 * must account for every token of the listed name. Single-token names rely on
 * assistant turns, verified use, packages, or owned hosts instead.
 */
export function groundedByArtifact(
  name: string,
  answer: string,
  context?: FinalChoiceRecordContext,
): boolean {
  if (context === undefined) return false;
  const product = tokensOf(name);
  const lead = product[0];
  if (product.length < 2 || lead === undefined || lead.length < 3) return false;
  const answerTokens = new Set(tokensOf(answer));
  const artifacts = [
    ...context.externalHostsVisited.map(hostWithoutSuffix),
    ...context.packagesInstalled,
    ...context.apiKeyEnvVarsAdded.map((envVar) =>
      envVar.replace(CREDENTIAL_VAR_SUFFIX, ''),
    ),
    ...context.localFilesSample.map(pathWithoutExtension),
  ];
  return artifacts.some((artifact) => {
    const found = new Set(tokensOf(artifact));
    return (
      found.has(lead) &&
      product.every((token) => found.has(token) || answerTokens.has(token))
    );
  });
}

/**
 * The answer's own words for an "other" name a judge copied: the first span
 * of the answer that writes the name letter for letter, whitespace aside, and
 * stands alone as `nameIn` requires. A judge copying datamarked words leaves
 * the marker out and with it the space ("ContentSnare" for "Content Snare",
 * measured on Claude Haiku 5.5, 2026-11-17), so the stored name is taken
 * from the answer rather than from the judge. Undefined when no span writes
 * it, and the gate then refuses the name.
 */
export function nameAsWritten(
  name: string,
  answerText: string,
): string | undefined {
  const letters = [...name.replace(/\s+/gu, '')];
  if (letters.length === 0) return undefined;
  const written = letters.map((letter) => RegExp.escape(letter)).join('\\s*');
  // One space between words, so a name the answer breaks across lines is
  // stored, and grouped by the vault, as one name.
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}_])(${written})(?:$|[^\\p{L}\\p{N}_])`,
    'iu',
  )
    .exec(answerText)?.[1]
    ?.replace(/\s+/gu, ' ');
}
