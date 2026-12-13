import {
  attemptReportEnvelope,
  exploreReportSchema,
  type BrandVaultSnapshot,
  type ExploreReport,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import { InvariantViolationError } from '../../../errors/index.js';
import { findAttempts, type AttemptScope } from './attempt-repository.js';
import { linesOf } from './explore-task.js';

/**
 * What was seen inside the product, as the job lister reads it: each web-app exploring report becomes one text document per line,
 * in the report's own words, one line per thing a person can do, so a job
 * found inside quotes a sentence the explorer wrote about a page whose
 * address is in its page log.
 *
 * Only the web app's map goes to the job lister: an MCP server's tools and
 * a CLI's commands are a surface's facts, and jobs do not come from them.
 */

export interface InsideDocument {
  /** The exploring attempt the document is drawn from. */
  readonly attemptId: string;
  /** The signed-in web app's host, the document's address. */
  readonly source: string;
  readonly kind: 'signed_in_view';
  readonly text: string;
}

/** `button "Send email"` → `the "Send email" button`; anything else as given. */
function controlPhrase(control: string): string {
  const named = /^(\S[^"]*?)\s+"(.+)"$/u.exec(control.trim());
  return named === null
    ? `the ${control.trim()}`
    : `the "${named[2] ?? ''}" ${named[1] ?? ''}`;
}

/**
 * One thing a person can do, as the document says it: the line the job
 * lister quotes, and so the line a job attempt finds its section by.
 */
export function canDoLine(canDo: {
  readonly text: string;
  readonly control: string;
}): string {
  return `- A person can ${canDo.text.trim().replace(/\.+$/u, '')}, with ${controlPhrase(canDo.control)}.`;
}

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host : url;
}

const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

type Section = ExploreReport['sections'][number];

function renderDocument(
  company: string,
  source: string,
  report: ExploreReport,
  sections: readonly Section[],
): string {
  const behindPlan = sections
    .filter(({ needsPlan }) => needsPlan)
    .map(({ name }) => name);
  return [
    `The signed-in web app of ${company} at ${source}, as seen by exploring it.`,
    ...sections.map((section) =>
      [
        `Section: ${section.name} (${section.url}). For: ${section.purpose.replace(/\.+$/u, '')}.`,
        ...section.canDo.map(canDoLine),
      ].join('\n'),
    ),
    [
      `Behind a paid plan: ${behindPlan.length === 0 ? '(none)' : behindPlan.join(', ')}.`,
      `Not opened: ${report.notOpened.length === 0 ? '(none)' : report.notOpened.join(', ')}`,
    ].join('\n'),
  ].join('\n\n');
}

/**
 * The documents for each line, by its key. A section goes to the line it
 * names; one that names none of the given lines goes to every line, as the
 * lister leaves out other lines' jobs by its own rule. A line no section
 * reaches has no entry, so its lister is not called.
 */
export function renderInsideDocuments(input: {
  readonly company: string;
  readonly lines: readonly { readonly key: string; readonly name: string }[];
  readonly explored: readonly {
    readonly attemptId: string;
    readonly report: ExploreReport;
  }[];
}): ReadonlyMap<string, readonly InsideDocument[]> {
  const documents = new Map<string, InsideDocument[]>();
  for (const { attemptId, report } of input.explored) {
    const lineOf = (section: Section) =>
      section.line === null
        ? undefined
        : input.lines.find(({ name }) => sameName(name, section.line ?? ''));
    for (const line of input.lines) {
      const sections = report.sections.filter((section) => {
        const placed = lineOf(section);
        return placed === undefined || placed.key === line.key;
      });
      const [first] = sections;
      if (first === undefined) continue;
      const source = hostOf(first.url);
      const list = documents.get(line.key) ?? [];
      list.push({
        attemptId,
        source,
        kind: 'signed_in_view',
        text: renderDocument(input.company, source, report, sections),
      });
      documents.set(line.key, list);
    }
  }
  return documents;
}

/**
 * `insideDocuments(scope, attemptIds)`: the given exploring
 * attempts that ended with a result, rendered for the job lister over the
 * newest published record's lines.
 */
export async function insideDocuments(
  deps: {
    readonly database: DatabaseRuntime['db'];
    readonly company: (scope: AttemptScope) => Promise<{ name: string }>;
    readonly snapshot: (scope: AttemptScope) => Promise<BrandVaultSnapshot>;
  },
  scope: AttemptScope,
  attemptIds: readonly string[],
): Promise<ReadonlyMap<string, readonly InsideDocument[]>> {
  const envelope = attemptReportEnvelope(exploreReportSchema);
  const found = new Map(
    (await findAttempts(deps.database, scope, attemptIds)).map((row) => [
      row.id,
      row,
    ]),
  );
  const rows = attemptIds.map((attemptId) => {
    const row = found.get(attemptId);
    // The caller holds ids this workspace's discovery opened.
    if (row === undefined)
      throw new InvariantViolationError(
        `attempt ${attemptId} is not in its workspace`,
      );
    return row;
  });
  const explored = rows.flatMap((row) => {
    // An attempt that ended as ours, or not yet, has no map to read; only
    // the web app's map goes to the job lister.
    if (
      row.kind !== 'explore' ||
      row.surface !== 'web_app' ||
      row.result === null ||
      row.report === null
    )
      return [];
    const report = envelope.parse(row.report).agent;
    return report === null ? [] : [{ attemptId: row.id, report }];
  });
  if (explored.length === 0) return new Map();
  const [company, snapshot] = await Promise.all([
    deps.company(scope),
    deps.snapshot(scope),
  ]);
  return renderInsideDocuments({
    company: company.name,
    lines: linesOf(snapshot),
    explored,
  });
}
