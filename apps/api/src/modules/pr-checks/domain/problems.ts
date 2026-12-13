/**
 * Where in the diff a failed entry's comment goes. Pure: the recommendations pass's observation of the failing
 * run and the PR's patches come in.
 */
import type { RecommendationWhatHappened } from '@agentrail/contracts';

/** What the pass observed on one run. */
export interface RunObservation {
  readonly runId: string;
  readonly whatHappened: RecommendationWhatHappened;
  readonly place: string | null;
  /** The agent's own words, when the observation quotes them. */
  readonly quote: string | null;
  /** The request the run made at the place, and what the build replied. */
  readonly request: string | null;
  readonly reply: {
    readonly status: number | null;
    readonly text: string | null;
  } | null;
}

/** One line the PR added, by file and line number in the new file. */
export interface AddedLine {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

/** The lines a file's unified diff adds, with their numbers in the new file. */
export function addedLinesOf(path: string, patch: string): AddedLine[] {
  const lines: AddedLine[] = [];
  let at = 0;
  for (const text of patch.split('\n')) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(text);
    if (header?.[1] !== undefined) {
      at = Number(header[1]);
      continue;
    }
    if (text.startsWith('+')) {
      lines.push({ path, line: at, text: text.slice(1) });
      at += 1;
    } else if (!text.startsWith('-') && !text.startsWith('\\')) at += 1;
    // `\ No newline at end of file` names no line of either file.
  }
  return lines;
}

/**
 * The added line a failing place is declared in, or undefined when
 * none is (it goes in the summary): an MCP tool's name as a string; a quoted
 * docs sentence; or the place's last name followed by `(` or `:` in a file
 * whose path holds an earlier part of the name (`verify(` in a file under
 * `src/domains/` for `api.mailer.example/domains/<id>/verify`).
 */
export function lineFor(
  place: string,
  quote: string | null,
  added: readonly AddedLine[],
): AddedLine | undefined {
  // An address's host names no part of the code: `api.mailer.example/…` keeps
  // its path's names only.
  const [first = '', ...rest] = place.trim().split('/');
  const words = rest.length > 0 && first.includes('.') ? rest.join('/') : place;
  const names = words
    .split(/[/.:\s]+/u)
    .filter((part) => part.length > 0 && !part.startsWith('<'));
  const last = names.at(-1);
  if (last === undefined) return undefined;
  const asString = added.find(
    (line) =>
      line.text.includes(`'${last}'`) || line.text.includes(`"${last}"`),
  );
  if (asString !== undefined) return asString;
  if (quote !== null && quote.length > 0) {
    const quoted = added.find((line) => line.text.includes(quote));
    if (quoted !== undefined) return quoted;
  }
  const earlier = names.slice(0, -1).map((part) => part.toLowerCase());
  const declared = new RegExp(
    String.raw`\b${last.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\s*[(:]`,
    'u',
  );
  return added.find(
    (line) =>
      declared.test(line.text) &&
      line.path
        .toLowerCase()
        .split('/')
        .some((segment) => earlier.some((part) => segment.includes(part))),
  );
}
