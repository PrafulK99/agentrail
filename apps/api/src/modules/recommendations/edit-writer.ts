import {
  recommendationLastPassSchema,
  recommendationObservationsSchema,
  type BrandVaultSnapshot,
  type RecommendationEdit,
} from '@agentrail/contracts';
import { placeOf } from '../simulation-judging/run-facts.js';
import { maskPlace } from '../../domain/place-masking.js';
import type { DatabaseExecutor } from '@agentrail/db';

import { datamark, pickMarker } from '../../domain/datamark.js';
import type { ModelClient } from '../../ports/model-client.js';
import {
  editAnswerSchema,
  editQuestion,
} from '../../prompts/recommendations/edit.js';
import {
  sentenceAnswerSchema,
  sentenceQuestion,
} from '../../prompts/recommendations/edit-sentence.js';
import { findCapturesOf, readFactEvidence } from '../brand-vaults/index.js';
import {
  loadRecord,
  RecordNotStoredError,
  type RecordStorage,
} from '../simulation-judging/record-loading.js';
import {
  addedParts,
  checkEdit,
  type CheckedFact,
  type WrittenTarget,
} from './edit-checks.js';
import { addressIn, isCompanyAddress } from './places.js';
import type { Scope } from './repository.js';

/**
 * Write the edit: the live page at the place from the Brand Vault's capture, one model
 * question for the change, the code checks, then one closed question per
 * added sentence. Only an edit that passes every check is stored.
 *
 * Not wired: `app.ts` passes no `EditWriting`, so the pass never calls this
 * and nothing is spent, until the per-sentence question passes its measured
 * test.
 */
export interface EditWriting {
  readonly editClient: ModelClient;
  readonly sentenceClient: ModelClient;
  /** A capture's bytes, by its SHA-256 (`captureKey`). */
  readonly captureBody: (sha256: string) => Promise<string>;
}

/** A row the pass hands the writer. */
export interface EditRow {
  readonly id: string;
  readonly whatHappened: string;
  readonly cause: string;
  readonly place: string;
  readonly observations: unknown;
  readonly lastPass: unknown;
}

export type EditOutcome =
  | { readonly kind: 'written'; readonly edit: RecommendationEdit }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'waiting'; readonly reason: string };

/** Every live fact of the company and its products, with its value as text. */
function liveFacts(snapshot: BrandVaultSnapshot): Map<string, string> {
  const facts = new Map<string, string>();
  const add = (
    lists: Record<
      string,
      readonly { id: string; value: unknown }[] | undefined
    >,
  ) => {
    for (const list of Object.values(lists))
      for (const fact of list ?? [])
        facts.set(
          fact.id,
          typeof fact.value === 'string'
            ? fact.value
            : JSON.stringify(fact.value),
        );
  };
  for (const owner of [snapshot.company, ...snapshot.products]) {
    add(owner.facts);
    for (const group of [
      owner.surfaces,
      owner.capabilities,
      owner.access_paths,
      owner.plans,
      owner.markers,
      owner.claims,
    ])
      for (const entity of group) add(entity.facts);
  }
  return facts;
}

/** A page's address without a trailing slash or `.md`: its variants match. */
function pageKey(host: string, path: string): string {
  return `${host.toLowerCase()}${path.replace(/\.md$/u, '').replace(/\/$/u, '')}`;
}

export async function writeEditFor(input: {
  readonly executor: DatabaseExecutor;
  readonly scope: Scope;
  readonly snapshot: BrandVaultSnapshot;
  readonly records: RecordStorage;
  readonly writing: EditWriting;
  readonly row: EditRow;
  /** The scenario asks and success checks the edit must not copy. */
  readonly askTexts: readonly string[];
}): Promise<EditOutcome> {
  const { snapshot, writing, row } = input;
  const lastPass = recommendationLastPassSchema.parse(row.lastPass);
  const observations = recommendationObservationsSchema.parse(row.observations);
  const place = lastPass.displayPlace ?? row.place;
  const pageAddress = place.includes(' ')
    ? undefined
    : addressIn(`https://${place}`);

  // Every address in the evidence runs that served the place.
  const requested = new Map<
    string,
    { method: string; url: string; status: number | null }
  >();
  for (const observation of observations) {
    let steps;
    try {
      // eslint-disable-next-line no-await-in-loop -- a few evidence runs, one at a time
      ({ steps } = await loadRecord(
        input.records,
        input.scope,
        observation.runId,
      ));
    } catch (error: unknown) {
      if (error instanceof RecordNotStoredError) continue;
      throw error;
    }
    for (const step of steps) {
      if (step.kind !== 'request') continue;
      const host = step.host.toLowerCase();
      if (!isCompanyAddress(snapshot, host, step.path)) continue;
      const matches =
        pageAddress !== undefined
          ? pageKey(host, step.path) ===
            pageKey(pageAddress.host, pageAddress.path)
          : maskPlace(placeOf(step)) === place;
      if (!matches) continue;
      const url = `https://${host}${step.path}`;
      requested.set(`${step.method} ${url}`, {
        method: step.method,
        url,
        status: step.status,
      });
    }
  }
  const pages = [...requested.values()].filter(
    (one) => one.status !== null && one.status < 400,
  );
  const missing = [...requested.values()].filter(
    (one) => one.status === 404 || one.status === 410,
  );
  if (pages.length === 0 && missing.length === 0)
    return { kind: 'waiting', reason: 'no evidence run requested the place' };

  const captures = await findCapturesOf(
    input.executor,
    pages.map((one) => one.url),
  );
  const newest = new Map<string, { sha256: string }>();
  for (const capture of captures) newest.set(capture.url, capture);
  const captured = new Map<string, string>();
  for (const page of pages) {
    const capture = newest.get(page.url);
    if (capture === undefined) continue;
    // eslint-disable-next-line no-await-in-loop -- a few pages, one at a time
    captured.set(page.url, await writing.captureBody(capture.sha256));
  }
  if (captured.size === 0 && missing.length === 0)
    return { kind: 'waiting', reason: 'no capture of the place yet' };

  const values = liveFacts(snapshot);
  const evidence = await readFactEvidence(input.executor, input.scope, [
    ...values.keys(),
  ]);
  const isCompanySource = (url: string) => {
    const address = addressIn(url);
    return (
      address !== undefined &&
      isCompanyAddress(snapshot, address.host, address.path)
    );
  };
  const facts = new Map<string, CheckedFact>(
    [...values].map(([id, valueText]) => [
      id,
      { valueText, sources: evidence.get(id) ?? [] },
    ]),
  );
  const sourced = [...facts].flatMap(([id, fact]) => {
    const source = fact.sources.find((one) => isCompanySource(one.url));
    return source === undefined
      ? []
      : [{ id, value: fact.valueText, sourceUrl: source.url }];
  });

  const runText = [
    lastPass.request ?? '',
    lastPass.reply?.text ?? '',
    lastPass.quote ?? '',
  ];
  const marker = pickMarker(runText);
  if (marker === undefined)
    return { kind: 'refused', reason: 'the run text holds every marker' };
  const reply = await writing.editClient.ask(
    editQuestion(
      {
        whatHappened: row.whatHappened,
        cause: row.cause,
        place: row.place,
        evidence: runText
          .filter((text) => text.length > 0)
          .map((text) => datamark(text, marker)),
        pages: [...captured].map(([url, body]) => ({ url, body })),
        missing: missing.map((one) => one.url),
        facts: sourced,
      },
      marker,
    ),
  );
  const answer = editAnswerSchema.parse(JSON.parse(reply.text));
  if (answer.decision === 'none')
    return { kind: 'refused', reason: 'the writer found no sourced change' };
  if (answer.decision === 'steps')
    return {
      kind: 'written',
      edit: { kind: 'steps', steps: answer.steps, needsRealPreview: true },
    };

  const targets: (WrittenTarget & { method: string })[] = answer.targets.map(
    (target) => {
      const method =
        [...requested.values()].find((one) => one.url === target.url)?.method ??
        'GET';
      return target.newFileBody.length > 0
        ? {
            change: 'new_file' as const,
            method,
            url: target.url,
            body: target.newFileBody,
            factIds: target.newFileFactIds,
          }
        : {
            change: 'passages' as const,
            method,
            url: target.url,
            passages: target.passages,
          };
    },
  );
  // Only addresses the evidence runs requested: never another host's page.
  if (
    targets.some((target) => !requested.has(`${target.method} ${target.url}`))
  )
    return {
      kind: 'refused',
      reason: 'the edit names an address no run requested',
    };
  const checked = checkEdit({
    targets,
    facts,
    isCompanySource,
    captured,
    askTexts: input.askTexts,
  });
  if (!checked.ok)
    return {
      kind: 'refused',
      reason: `check ${String(checked.check)}: ${checked.reason}`,
    };
  for (const part of addedParts(targets)) {
    // eslint-disable-next-line no-await-in-loop -- one closed question per sentence
    const stated = await writing.sentenceClient.ask(
      sentenceQuestion({
        sentence: part.text,
        facts: part.factIds.flatMap((id) => {
          const fact = facts.get(id);
          return fact === undefined
            ? []
            : [
                {
                  value: fact.valueText,
                  excerpt:
                    fact.sources.find((one) => isCompanySource(one.url))
                      ?.excerpt ?? null,
                },
              ];
        }),
      }),
    );
    if (sentenceAnswerSchema.parse(JSON.parse(stated.text)).answer === 'no')
      return {
        kind: 'refused',
        reason: 'check 3: the cited facts do not state an added sentence',
      };
  }
  const cited = [...new Set(addedParts(targets).flatMap((p) => p.factIds))];
  return {
    kind: 'written',
    edit: {
      kind: 'content',
      vaultVersionId: snapshot.versionId,
      targets: targets.map((target) =>
        target.change === 'new_file'
          ? {
              change: 'new_file',
              method: target.method,
              url: target.url,
              contentType: target.url.endsWith('.txt')
                ? 'text/plain; charset=utf-8'
                : 'text/markdown; charset=utf-8',
              body: target.body,
              factIds: [...target.factIds],
            }
          : {
              change: 'passages',
              method: target.method,
              url: target.url,
              capturedSha256: newest.get(target.url)?.sha256 ?? '',
              passages: target.passages.map((one) => ({
                before: one.before,
                after: one.after,
                factIds: [...one.factIds],
              })),
            },
      ),
      facts: cited.flatMap((id) => {
        const fact = facts.get(id);
        const source = fact?.sources.find((one) => isCompanySource(one.url));
        return fact === undefined || source === undefined
          ? []
          : [
              {
                id,
                value: fact.valueText,
                sourceUrl: source.url,
                excerpt: source.excerpt,
              },
            ];
      }),
    },
  };
}

/**
 * The first day a capture of an edited address differs from the capture the
 * edit was written from: null while none does.
 */
export function placeChangedAt(
  edit: Extract<RecommendationEdit, { kind: 'content' }>,
  captures: readonly {
    readonly url: string;
    readonly sha256: string;
    readonly fetched_at: Date;
  }[],
): Date | null {
  let first: Date | null = null;
  for (const target of edit.targets) {
    if (target.change !== 'passages') continue;
    const ofUrl = captures.filter((one) => one.url === target.url);
    const baseline = ofUrl.find((one) => one.sha256 === target.capturedSha256);
    if (baseline === undefined) continue;
    const changed = ofUrl.find(
      (one) =>
        one.fetched_at > baseline.fetched_at &&
        one.sha256 !== target.capturedSha256,
    );
    if (changed !== undefined && (first === null || changed.fetched_at < first))
      first = changed.fetched_at;
  }
  return first;
}
