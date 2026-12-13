import { databaseHooks } from '../../ports/database-hooks.js';
import {
  captureRequestUrlsSchema,
  captureResultsSchema,
  researchRunReusedUrlsSchema,
  type BrandResearchTrigger,
  type CaptureRequestUrl,
  type ResearchRunSource,
  type OrganizationPlanTier,
} from '@agentrail/contracts';
import {
  type DB,
  type DatabaseExecutor,
  type Selectable,
  sql,
} from '@agentrail/db';

import { statementChunks } from './statement-chunks.js';

import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import type {
  CandidateSource,
  CurrentEvidence,
  CurrentFact,
  EntityRef,
  Excerpt,
  Finding,
} from './research/candidate.js';
import { entityIdentity, sourceOrigin } from './research/candidate.js';

/**
 * The Brand Vault's own tables: entities, facts, evidence, research runs and
 * versions. Every read
 * and write here carries both scope ids, except the two refresh reads named
 * in agentrail/packages/db/AGENTS.md. Capture rows and requests are in
 * capture-repository.ts.
 */

export interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

export type EntityRow = Selectable<DB['brand_entities']>;
export type ResearchRunRow = Selectable<DB['brand_research_runs']>;

/** The triggers whose runs read the whole site: "the newest full run". */
export const FULL_RUN_TRIGGERS = ['first_fill', 'weekly', 'admin'] as const;

/**
 * The workspace's name and website, which research starts from. Nothing for
 * a deleted workspace or one whose organization is not active, so a research
 * event sent before either changed asks no provider or model.
 */
export function findWorkspaceSite(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<
  | {
      name: string;
      website_url: string | null;
      normalized_domain: string | null;
    }
  | undefined
> {
  return executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select([
      'workspaces.name',
      'workspaces.website_url',
      'workspaces.normalized_domain',
    ])
    .where('workspaces.org_id', '=', scope.orgId)
    .where('workspaces.id', '=', scope.workspaceId)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
}

/**
 * Inserts the run's row under the id the function derived from its Inngest
 * run. A retried begin step whose insert already committed writes nothing.
 */
export async function insertResearchRun(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly runId: string;
    readonly trigger: BrandResearchTrigger;
    /** The Inngest run that owns the row, for the gone-runs sweep. */
    readonly inngestRunId: string;
    readonly now: Date;
  },
): Promise<void> {
  await executor
    .insertInto('brand_research_runs')
    .values({
      id: input.runId,
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      trigger: input.trigger,
      inngest_run_id: input.inngestRunId,
      started_at: input.now,
    })
    .onConflict((oc) => oc.column('id').doNothing())
    .execute();
}

/**
 * The newest version published while one of these runs was in progress:
 * between its start and its end (or now, for one still running). No other
 * publish can fall in that window, since a person's edit and every other
 * run wait while a run of the workspace is in progress. Undefined when none
 * was.
 */
export async function findVersionPublishedDuring(
  executor: DatabaseExecutor,
  input: Scope & { readonly runIds: readonly string[]; readonly now: Date },
): Promise<string | undefined> {
  if (input.runIds.length === 0) return undefined;
  const row = await executor
    .selectFrom('brand_vault_versions as version')
    .innerJoin('brand_research_runs as run', (join) =>
      join
        .onRef('run.org_id', '=', 'version.org_id')
        .onRef('run.workspace_id', '=', 'version.workspace_id'),
    )
    .select('version.id')
    .where('version.org_id', '=', input.orgId)
    .where('version.workspace_id', '=', input.workspaceId)
    .where('run.id', 'in', input.runIds)
    .whereRef('version.created_at', '>=', 'run.started_at')
    .where((eb) =>
      eb(
        'version.created_at',
        '<=',
        eb.fn.coalesce('run.ended_at', eb.val(input.now)),
      ),
    )
    .orderBy('version.created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.id;
}

/**
 * Every entity holding a live credential (ours or a person's) (a login, a key), by kind
 * and key: research's resolve counts each as stored (`sameOnOneHost`).
 */
export async function listCredentialSurfaces(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<EntityRef[]> {
  const rows = await executor
    .selectFrom('simulation_test_credentials as credential')
    .innerJoin('brand_entities as entity', (join) =>
      join
        .onRef('entity.org_id', '=', 'credential.org_id')
        .onRef('entity.workspace_id', '=', 'credential.workspace_id')
        .onRef('entity.id', '=', 'credential.surface_entity_id'),
    )
    .select(['entity.kind', 'entity.key'])
    .where('credential.org_id', '=', scope.orgId)
    .where('credential.workspace_id', '=', scope.workspaceId)
    .where('credential.deleted_at', 'is', null)
    .execute();
  return rows.map((row) => ({ kind: row.kind, key: row.key }));
}

/**
 * The attempts a scoped decide weighed: each
 * gets the run's id, in the decide's transaction, so the next decide
 * weighs only what ended after. Only rows not weighed yet.
 */
export async function markAttemptsWeighed(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly researchRunId: string;
    readonly attemptIds: readonly string[];
  },
): Promise<void> {
  if (input.attemptIds.length === 0) return;
  await executor
    .updateTable('brand_attempts')
    .set({ research_run_id: input.researchRunId })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', 'in', input.attemptIds)
    .where('research_run_id', 'is', null)
    .execute();
}

/**
 * Ends a run that is still running, with the private documents it read
 * (`[]` when none) and, for a failed run, the customer's sentence. An ended
 * run stays as it is, so a replayed step writes nothing.
 */
export async function endResearchRun(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly runId: string;
    readonly sources: readonly ResearchRunSource[];
    readonly failureCause: string | null;
    readonly now: Date;
  },
): Promise<boolean> {
  const ended = await executor
    .updateTable('brand_research_runs')
    .set({
      ended_at: input.now,
      sources: JSON.stringify(input.sources),
      failure_cause: input.failureCause,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .where('ended_at', 'is', null)
    .executeTakeFirst();
  return ended.numUpdatedRows > 0n;
}

/**
 * Fails the given unended research runs in one write across workspaces, each
 * matched by its own org, workspace and id, with no sources. Answers the ids
 * of the runs it ended.
 */
export async function failResearchRuns(
  executor: DatabaseExecutor,
  input: {
    readonly runs: readonly (Scope & { readonly runId: string })[];
    readonly failureCause: string;
    readonly now: Date;
  },
): Promise<string[]> {
  if (input.runs.length === 0) return [];
  const ended = await executor
    .updateTable('brand_research_runs')
    .set({
      ended_at: input.now,
      sources: JSON.stringify([]),
      failure_cause: input.failureCause,
    })
    // Three array parameters however many runs (see `endGoneAttempts`).
    .where(
      sql<boolean>`(org_id, workspace_id, id) in (select * from unnest(${input.runs.map((run) => run.orgId)}::uuid[], ${input.runs.map((run) => run.workspaceId)}::uuid[], ${input.runs.map((run) => run.runId)}::uuid[]))`,
    )
    .where('ended_at', 'is', null)
    .returning('id')
    .execute();
  return ended.map(({ id }) => id);
}

/**
 * Locks the run's row until the transaction ends and answers whether it has
 * ended: a write made for a run that has ended (failed by the gone-runs
 * sweep, say, while its function still ran) is refused, and a `failRun`
 * waits for a write already under way. `absent` when no such row exists.
 */
export async function lockResearchRun(
  executor: DatabaseExecutor,
  input: Scope & { readonly runId: string },
): Promise<'absent' | 'unended' | 'ended'> {
  const row = await executor
    .selectFrom('brand_research_runs')
    .select('ended_at')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) return 'absent';
  return row.ended_at === null ? 'unended' : 'ended';
}

/** An unended research run and the Inngest run that owns it. */
export interface OwnedResearchRun {
  readonly runId: string;
  readonly orgId: string;
  readonly workspaceId: string;
  readonly inngestRunId: string;
}

/**
 * Every workspace's unended research runs with an owning run that started
 * before `startedBefore`, for the gone-runs sweep. Rows made before the run
 * id was stored have none and are left alone. The sweep holds no tenant;
 * every write after takes both predicates from the row.
 */
export async function findOwnedUnendedResearchRuns(
  executor: DatabaseExecutor,
  startedBefore: Date,
): Promise<readonly OwnedResearchRun[]> {
  const rows = await executor
    .selectFrom('brand_research_runs')
    .select(['id', 'org_id', 'workspace_id', 'inngest_run_id'])
    .where('ended_at', 'is', null)
    .where('inngest_run_id', 'is not', null)
    .where('started_at', '<', startedBefore)
    .execute();
  return rows.flatMap((row) =>
    row.inngest_run_id === null
      ? []
      : [
          {
            runId: row.id,
            orgId: row.org_id,
            workspaceId: row.workspace_id,
            inngestRunId: row.inngest_run_id,
          },
        ],
  );
}

/**
 * Whether another of the workspace's runs is still in progress: a run row
 * with no `ended_at` other than this run's own. A person's edit has no row of its own, so `runId`
 * is null and any row counts.
 */
export async function hasOtherResearchRunInProgress(
  executor: DatabaseExecutor,
  input: Scope & { readonly runId: string | null },
): Promise<boolean> {
  let query = executor
    .selectFrom('brand_research_runs')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('ended_at', 'is', null);
  if (input.runId !== null) query = query.where('id', '<>', input.runId);
  const row = await query.limit(1).executeTakeFirst();
  return row !== undefined;
}

/**
 * The newest run of a full trigger that ended without failing, by start time
 * (database design §6): what a weekly or Admin run reads again.
 */
export function findNewestFullRun(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<{ id: string } | undefined> {
  // Ended runs only: a begin step retried after its own insert committed
  // must not find its own, still empty, row. Not a failed one: it stopped
  // before reading all it would have, so what it read is not what research
  // reads, and asking only for that would retire every stored fact read from
  // the rest.
  return executor
    .selectFrom('brand_research_runs')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('trigger', 'in', FULL_RUN_TRIGGERS)
    .where('ended_at', 'is not', null)
    .where('failure_cause', 'is', null)
    .orderBy('started_at', 'desc')
    .limit(1)
    .executeTakeFirst();
}

/** Every result the run's capture requests reported. */
export async function findRunResults(
  executor: DatabaseExecutor,
  input: Scope & { readonly runId: string },
): Promise<unknown[]> {
  const rows = await executor
    .selectFrom('brand_capture_requests')
    .select('results')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('research_run_id', '=', input.runId)
    .where('results', 'is not', null)
    .execute();
  return rows.flatMap((row) => (Array.isArray(row.results) ? row.results : []));
}

/**
 * Adds to the run's record the public documents it took from a read under 24
 * hours old instead of asking for them, each once, as asked: what
 * `findRunReadUrls` reads back beside its capture requests.
 */
export async function addRunReusedUrls(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly runId: string;
    readonly urls: readonly CaptureRequestUrl[];
  },
): Promise<void> {
  // A step retried after this committed adds nothing twice.
  await executor
    .updateTable('brand_research_runs')
    .set({
      reused_urls: sql`(
        select coalesce(jsonb_agg(distinct entry), '[]'::jsonb)
        from jsonb_array_elements(
          reused_urls || ${JSON.stringify(
            researchRunReusedUrlsSchema.parse(input.urls),
          )}::jsonb
        ) as entry
      )`,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .execute();
}

/**
 * Every URL the run read, with the kind it was asked for: what its capture
 * requests read, and what it reused from a read under 24 hours old. A weekly
 * or Admin run asks for them again as what they were (a competitor's
 * homepage stays one).
 */
export async function findRunReadUrls(
  executor: DatabaseExecutor,
  input: Scope & { readonly runId: string },
): Promise<CaptureRequestUrl[]> {
  const run = await executor
    .selectFrom('brand_research_runs')
    .select('reused_urls')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .executeTakeFirstOrThrow();
  const rows = await executor
    .selectFrom('brand_capture_requests')
    .select(['urls', 'results'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('research_run_id', '=', input.runId)
    .where('results', 'is not', null)
    .execute();
  const requested = rows.flatMap((row) => {
    const kinds = new Map(
      captureRequestUrlsSchema
        .parse(row.urls)
        .map((entry) => [entry.url, entry.kind]),
    );
    return captureResultsSchema.parse(row.results).flatMap((result) => {
      if (result.status !== 'read') return [];
      const kind = kinds.get(result.url);
      // The worker reports each requested URL under the URL it was asked.
      if (kind === undefined)
        throw new InvariantViolationError(
          'Reading a research run failed: a capture result names a URL its request did not ask for',
        );
      return [{ url: result.url, kind }];
    });
  });
  const read = new Map(
    [...researchRunReusedUrlsSchema.parse(run.reused_urls), ...requested].map(
      (entry) => [entry.url, entry] as const,
    ),
  );
  return [...read.values()];
}

/**
 * Each URL's hash in the newest request that read it, for the change check
 * (database design §8: the newest change request holds it).
 */
export async function findNewestReadHashes(
  executor: DatabaseExecutor,
  input: Scope & { readonly urls: readonly string[] },
): Promise<Map<string, string>> {
  if (input.urls.length === 0) return new Map();
  // Only runs that ended without failing: a failed run wrote no facts, so a
  // stage its reads would skip has nothing stored to stand on.
  const rows = await sql<{ url: string; sha256: string }>`
    select distinct on (result->>'url') result->>'url' as url, result->>'sha256' as sha256
    from brand_capture_requests request
      join brand_research_runs run
        on run.org_id = request.org_id
        and run.workspace_id = request.workspace_id
        and run.id = request.research_run_id,
      jsonb_array_elements(request.results) as result
    where request.org_id = ${input.orgId}
      and request.workspace_id = ${input.workspaceId}
      and request.results is not null
      and run.ended_at is not null
      and run.failure_cause is null
      and result->>'status' = 'read'
      and result->>'url' = any(${[...input.urls]}::text[])
    order by result->>'url', request.created_at desc
  `.execute(executor);
  return new Map(rows.rows.map((row) => [row.url, row.sha256]));
}

/** A page a list question read, as the bytes it read. */
export interface AnsweredPage {
  readonly url: string;
  readonly sha256: string;
}

/**
 * Each answered list question of a run, with every page it read: written in
 * the transaction that writes the facts its answer gave, so a question
 * recorded here has its facts stored. A dropped or failed question is never
 * recorded, and so is asked again. One question answered twice in a run --
 * two products listing the same job, whose steps share a page -- is one set
 * of pages: a page is written once per question.
 */
export async function insertResearchAnswers(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly researchRunId: string;
    readonly answers: readonly {
      readonly question: string;
      readonly pages: readonly AnsweredPage[];
    }[];
  },
): Promise<void> {
  const pages = new Map<string, { readonly question: string } & AnsweredPage>();
  for (const { question, pages: read } of input.answers)
    for (const page of read)
      pages.set(JSON.stringify([question, page.url]), { question, ...page });
  const rows = [...pages.values()].map(({ question, url, sha256 }) => ({
    org_id: input.orgId,
    workspace_id: input.workspaceId,
    research_run_id: input.researchRunId,
    question,
    url,
    sha256,
  }));
  if (rows.length === 0) return;
  await executor.insertInto('brand_research_answers').values(rows).execute();
}

/**
 * The pages each of these questions read in its newest answer: a refresh
 * asks a question again only when one of them changed, or its pages did.
 */
export async function findNewestAnswers(
  executor: DatabaseExecutor,
  input: Scope & { readonly questions: readonly string[] },
): Promise<Map<string, AnsweredPage[]>> {
  if (input.questions.length === 0) return new Map();
  const rows = await sql<{ question: string; url: string; sha256: string }>`
    with newest as (
      select distinct on (question) question, research_run_id
      from brand_research_answers
      where org_id = ${input.orgId}
        and workspace_id = ${input.workspaceId}
        and question = any(${[...input.questions]}::text[])
      order by question, created_at desc
    )
    select answer.question, answer.url, answer.sha256
    from brand_research_answers answer
      join newest
        on newest.question = answer.question
        and newest.research_run_id = answer.research_run_id
    where answer.org_id = ${input.orgId}
      and answer.workspace_id = ${input.workspaceId}
  `.execute(executor);
  const answers = new Map<string, AnsweredPage[]>();
  for (const { question, url, sha256 } of rows.rows)
    answers.set(question, [...(answers.get(question) ?? []), { url, sha256 }]);
  return answers;
}

/** The docs pages a job lister's answer cited for one job, none when it cited none. */
export interface ListedJobPages {
  readonly jobKey: string;
  readonly pages: readonly string[];
}

/**
 * The pages each job a run's job listers answered cited, under the job's
 * stored key: written with the facts those answers gave, so a job recorded
 * here has its facts stored. One job listed twice in a run -- two lines
 * naming it -- keeps every page either cited.
 */
export async function insertListedJobPages(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly researchRunId: string;
    readonly jobs: readonly ListedJobPages[];
  },
): Promise<void> {
  const pages = new Map<string, Set<string>>();
  for (const { jobKey, pages: cited } of input.jobs)
    pages.set(jobKey, new Set([...(pages.get(jobKey) ?? []), ...cited]));
  const rows = [...pages].map(([jobKey, cited]) => ({
    org_id: input.orgId,
    workspace_id: input.workspaceId,
    research_run_id: input.researchRunId,
    job_key: jobKey,
    pages: [...cited],
  }));
  if (rows.length === 0) return;
  await executor.insertInto('brand_research_job_pages').values(rows).execute();
}

/**
 * The pages the newest job lister answer that listed each of these jobs
 * cited for it. A job no recorded answer listed is absent.
 */
export async function findNewestJobPages(
  executor: DatabaseExecutor,
  input: Scope & { readonly jobKeys: readonly string[] },
): Promise<Map<string, string[]>> {
  if (input.jobKeys.length === 0) return new Map();
  const rows = await executor
    .selectFrom('brand_research_job_pages')
    .distinctOn('job_key')
    .select(['job_key', 'pages'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('job_key', 'in', [...input.jobKeys])
    .orderBy('job_key')
    .orderBy('created_at', 'desc')
    .execute();
  return new Map(rows.map(({ job_key, pages }) => [job_key, pages]));
}

/**
 * A page a live fact's model answer was drawn from, as the bytes that answer
 * read: for each fact, the newest capture of each page it cites. A stage
 * whose pages are still these bytes stands on an answer already given; a
 * question that was dropped or failed wrote no evidence, so its pages never
 * appear here at the bytes it was asked about.
 */
export interface AnsweredSource {
  readonly url: string;
  readonly sha256: string;
  readonly entity: EntityRef;
  readonly attribute: Selectable<DB['brand_facts']>['attribute'];
  readonly link: EntityRef | null;
}

export async function findAnsweredSources(
  executor: DatabaseExecutor,
  input: Scope & { readonly urls: readonly string[] },
): Promise<AnsweredSource[]> {
  if (input.urls.length === 0) return [];
  type Kind = Selectable<DB['brand_entities']>['kind'];
  const rows = await sql<{
    url: string;
    sha256: string;
    entity_kind: Kind;
    entity_key: string;
    attribute: AnsweredSource['attribute'];
    linked_kind: Kind | null;
    linked_key: string | null;
  }>`
    select distinct on (fact.id, capture.url)
      capture.url, capture.sha256,
      entity.kind as entity_kind, entity.key as entity_key, fact.attribute,
      linked.kind as linked_kind, linked.key as linked_key
    from brand_fact_evidence evidence
      join brand_facts fact
        on fact.org_id = evidence.org_id
        and fact.workspace_id = evidence.workspace_id
        and fact.id = evidence.fact_id
      join brand_entities entity
        on entity.org_id = fact.org_id
        and entity.workspace_id = fact.workspace_id
        and entity.id = fact.entity_id
      left join brand_entities linked
        on linked.org_id = fact.org_id
        and linked.workspace_id = fact.workspace_id
        and linked.id = fact.value_entity_id
      join brand_captures capture on capture.id = evidence.capture_id
    where evidence.org_id = ${input.orgId}
      and evidence.workspace_id = ${input.workspaceId}
      and evidence.origin = 'model'
      and fact.status = 'live'
      and capture.url = any(${[...input.urls]}::text[])
    order by fact.id, capture.url, capture.fetched_at desc
  `.execute(executor);
  return rows.rows.map((row) => ({
    url: row.url,
    sha256: row.sha256,
    entity: { kind: row.entity_kind, key: row.entity_key },
    attribute: row.attribute,
    link:
      row.linked_kind === null || row.linked_key === null
        ? null
        : { kind: row.linked_kind, key: row.linked_key },
  }));
}

export function listEntities(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<EntityRow[]> {
  return executor
    .selectFrom('brand_entities')
    .selectAll()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .execute();
}

/**
 * The entities the page shows: those a live fact other than their link to an
 * owner says something about. Entity rows are never deleted, so one whose
 * facts were all deleted, or whose only live fact is its `belongs_to`, is
 * left out here rather than shown as a bare heading.
 */
export function listPageEntities(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<Pick<EntityRow, 'id' | 'kind' | 'key'>[]> {
  return executor
    .selectFrom('brand_entities')
    .select(['brand_entities.id', 'brand_entities.kind', 'brand_entities.key'])
    .where('brand_entities.org_id', '=', scope.orgId)
    .where('brand_entities.workspace_id', '=', scope.workspaceId)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('brand_facts')
          .select(sql`1`.as('present'))
          .whereRef('brand_facts.entity_id', '=', 'brand_entities.id')
          .where('brand_facts.org_id', '=', scope.orgId)
          .where('brand_facts.workspace_id', '=', scope.workspaceId)
          .where('brand_facts.status', '=', 'live')
          .where('brand_facts.attribute', '!=', 'belongs_to'),
      ),
    )
    .execute();
}

/**
 * Inserts the entities that don't exist yet (a key belongs to one entity for
 * good) and returns every named entity's id by `entityIdentity`.
 */
export async function ensureEntities(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly entities: readonly EntityRef[];
    readonly now: Date;
  },
): Promise<Map<string, string>> {
  const unique = [
    ...new Map(
      input.entities.map((ref) => [entityIdentity(ref), ref]),
    ).values(),
  ];
  if (unique.length === 0) return new Map();
  const values = unique.map((ref) => ({
    org_id: input.orgId,
    workspace_id: input.workspaceId,
    kind: ref.kind,
    key: ref.key,
    created_at: input.now,
  }));
  for (const chunk of statementChunks(values)) {
    // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
    await executor
      .insertInto('brand_entities')
      .values(chunk)
      .onConflict((conflict) =>
        conflict.columns(['org_id', 'workspace_id', 'kind', 'key']).doNothing(),
      )
      .execute();
  }
  const rows = await executor
    .selectFrom('brand_entities')
    .select(['id', 'kind', 'key'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where((eb) =>
      eb.or(
        unique.map((ref) =>
          eb.and([eb('kind', '=', ref.kind), eb('key', '=', ref.key)]),
        ),
      ),
    )
    .execute();
  return new Map(rows.map((row) => [entityIdentity(row), row.id]));
}

const EVIDENCE_SOURCE_COLUMNS = [
  'origin',
  'capture_id',
  'private_url',
  'private_sha256',
  'private_fetched_at',
  'simulation_run_id',
  'attempt_id',
  'excerpt',
  'located',
  'provider',
  'research_confidence',
] as const;

/**
 * Moves every live fact about, or linking to, a company entity under another
 * key onto the company under `companyKey`, the site's registrable domain
 * now, as a competitor's website change moves its facts: each value goes
 * live on the current key (or joins the row already live there) with its
 * evidence and its author, and the old row is deleted. The old entity stays,
 * with no live fact: a key belongs to one entity for good. Returns the
 * deleted rows' ids.
 */
export async function moveCompanyFacts(
  executor: DatabaseExecutor,
  input: Scope & { readonly companyKey: string; readonly now: Date },
): Promise<string[]> {
  const scope = { orgId: input.orgId, workspaceId: input.workspaceId };
  const stale = new Set(
    (
      await executor
        .selectFrom('brand_entities')
        .select('id')
        .where('org_id', '=', input.orgId)
        .where('workspace_id', '=', input.workspaceId)
        .where('kind', '=', 'company')
        .where('key', '!=', input.companyKey)
        .execute()
    ).map(({ id }) => id),
  );
  if (stale.size === 0) return [];
  const facts = await executor
    .selectFrom('brand_facts')
    .select([...PAGE_FACT_COLUMNS, 'status_changed_by'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('status', '=', 'live')
    .where((eb) =>
      eb.or([
        eb('entity_id', 'in', [...stale]),
        eb('value_entity_id', 'in', [...stale]),
      ]),
    )
    .orderBy('id')
    .forUpdate()
    .execute();
  if (facts.length === 0) return [];
  const company = { kind: 'company', key: input.companyKey } as const;
  const ids = await ensureEntities(executor, {
    ...scope,
    entities: [company],
    now: input.now,
  });
  const companyId = ids.get(entityIdentity(company));
  if (companyId === undefined)
    throw new InvariantViolationError(
      'Moving the company facts failed: the company under its current key was not stored',
    );
  const onCompany = (id: string) => (stale.has(id) ? companyId : id);
  const deleted: string[] = [];
  for (const fact of facts) {
    const entityId = onCompany(fact.entity_id);
    const linkedEntityId =
      fact.value_entity_id === null ? null : onCompany(fact.value_entity_id);
    // Sequential: one transaction connection, and each move reads the rows
    // the one before it wrote.
    // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
    const live = await executor
      .selectFrom('brand_facts')
      .select('id')
      .where('org_id', '=', input.orgId)
      .where('workspace_id', '=', input.workspaceId)
      .where('entity_id', '=', entityId)
      .where('attribute', '=', fact.attribute)
      .where(sql<boolean>`value = ${JSON.stringify(fact.value)}::jsonb`)
      .where(
        sql<boolean>`value_entity_id is not distinct from ${linkedEntityId}::uuid`,
      )
      .where('status', '=', 'live')
      .executeTakeFirst();
    const target =
      live ??
      // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
      (await executor
        .insertInto('brand_facts')
        .values({
          org_id: input.orgId,
          workspace_id: input.workspaceId,
          entity_id: entityId,
          attribute: fact.attribute,
          value: JSON.stringify(fact.value),
          value_entity_id: linkedEntityId,
          ...buildStatusChange<'live'>({
            status: 'live',
            changedBy: fact.status_changed_by,
            now: input.now,
          }),
          created_at: input.now,
        })
        .returning('id')
        .executeTakeFirstOrThrow());
    // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
    await executor
      .insertInto('brand_fact_evidence')
      .columns([
        'org_id',
        'workspace_id',
        'fact_id',
        ...EVIDENCE_SOURCE_COLUMNS,
        'created_at',
      ])
      .expression((eb) =>
        eb
          .selectFrom('brand_fact_evidence')
          .select([
            'org_id',
            'workspace_id',
            sql<string>`${target.id}::uuid`.as('fact_id'),
            ...EVIDENCE_SOURCE_COLUMNS,
            'created_at',
          ])
          .where('org_id', '=', input.orgId)
          .where('workspace_id', '=', input.workspaceId)
          .where('fact_id', '=', fact.id),
      )
      .onConflict((conflict) => conflict.doNothing())
      .execute();
    // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
    await executor
      .updateTable('brand_facts')
      .set(
        buildStatusChange<'deleted'>({
          status: 'deleted',
          changedBy: null,
          now: input.now,
        }),
      )
      .where('org_id', '=', input.orgId)
      .where('workspace_id', '=', input.workspaceId)
      .where('id', '=', fact.id)
      .where('status', '=', 'live')
      .execute();
    deleted.push(fact.id);
  }
  return deleted;
}

/** Product keys referenced by workflows that have not been deleted. */
export async function listWorkflowProductKeys(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<Set<string>> {
  const rows = await executor
    .selectFrom('workflows')
    .select('product_key')
    .distinct()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .execute();
  return new Set(rows.map(({ product_key }) => product_key));
}

/**
 * Every fact, live and deleted, with its evidence and the URL of each public
 * source: a deleted row tells research not to bring back what a person
 * deleted.
 */
export async function listCurrentFacts(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<CurrentFact[]> {
  const facts = await executor
    .selectFrom('brand_facts as fact')
    .innerJoin('brand_entities as entity', (join) =>
      join
        .onRef('entity.org_id', '=', 'fact.org_id')
        .onRef('entity.workspace_id', '=', 'fact.workspace_id')
        .onRef('entity.id', '=', 'fact.entity_id'),
    )
    .leftJoin('brand_entities as linked', (join) =>
      join
        .onRef('linked.org_id', '=', 'fact.org_id')
        .onRef('linked.workspace_id', '=', 'fact.workspace_id')
        .onRef('linked.id', '=', 'fact.value_entity_id'),
    )
    .select([
      'fact.id',
      'fact.attribute',
      'fact.value',
      'fact.status',
      'fact.status_changed_by',
      'entity.kind as entity_kind',
      'entity.key as entity_key',
      'linked.kind as linked_kind',
      'linked.key as linked_key',
    ])
    .where('fact.org_id', '=', scope.orgId)
    .where('fact.workspace_id', '=', scope.workspaceId)
    .orderBy('fact.id')
    .execute();
  const evidence = await executor
    .selectFrom('brand_fact_evidence as evidence')
    .innerJoin('brand_facts as fact', (join) =>
      join
        .onRef('fact.org_id', '=', 'evidence.org_id')
        .onRef('fact.workspace_id', '=', 'evidence.workspace_id')
        .onRef('fact.id', '=', 'evidence.fact_id'),
    )
    .leftJoin('brand_captures as capture', 'capture.id', 'evidence.capture_id')
    .leftJoin('brand_attempts as attempt', (join) =>
      join
        .onRef('attempt.org_id', '=', 'evidence.org_id')
        .onRef('attempt.workspace_id', '=', 'evidence.workspace_id')
        .onRef('attempt.id', '=', 'evidence.attempt_id'),
    )
    .select([
      'evidence.fact_id',
      'evidence.origin',
      'evidence.capture_id',
      'evidence.private_url',
      'evidence.private_sha256',
      'evidence.simulation_run_id',
      'evidence.attempt_id',
      'attempt.kind as attempt_kind',
      'attempt.product_key as attempt_product_key',
      'attempt.capability_key as attempt_capability_key',
      'attempt.surface as attempt_surface',
      'evidence.provider',
      'evidence.research_confidence',
      'evidence.excerpt',
      'capture.url as capture_url',
    ])
    .where('evidence.org_id', '=', scope.orgId)
    .where('evidence.workspace_id', '=', scope.workspaceId)
    .execute();
  const byFact = new Map<string, CurrentEvidence[]>();
  for (const row of evidence) {
    const list = byFact.get(row.fact_id) ?? [];
    list.push({
      origin: row.origin,
      url: row.capture_url ?? row.private_url,
      captureId: row.capture_id,
      privateUrl: row.private_url,
      privateSha256: row.private_sha256,
      simulationRunId: row.simulation_run_id,
      attemptId: row.attempt_id,
      // The foreign key keeps the attempt while its evidence stands.
      attemptScope:
        row.attempt_kind === null
          ? null
          : {
              kind: row.attempt_kind,
              productKey: row.attempt_product_key,
              capabilityKey: row.attempt_capability_key,
              surface: row.attempt_surface,
            },
      provider: row.provider,
      confidence: row.research_confidence,
      excerpt: row.excerpt,
    });
    byFact.set(row.fact_id, list);
  }
  return facts.map((row) => ({
    id: row.id,
    entity: { kind: row.entity_kind, key: row.entity_key },
    attribute: row.attribute,
    value: row.value as Record<string, unknown>,
    link:
      row.linked_kind !== null && row.linked_key !== null
        ? { kind: row.linked_kind, key: row.linked_key }
        : null,
    status: row.status,
    statusChangedBy: row.status_changed_by,
    evidence: byFact.get(row.id) ?? [],
  }));
}

/** One fact row to insert, its entities already resolved to ids. */
export interface FactRowInsert {
  readonly finding: Finding;
  readonly entityId: string;
  readonly linkEntityId: string | null;
}

/**
 * Inserts research's facts, live, in as few statements as PostgreSQL's
 * parameter limit allows, and returns their ids in the same order.
 */
export async function insertFacts(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly facts: readonly FactRowInsert[];
    readonly now: Date;
  },
): Promise<string[]> {
  if (input.facts.length === 0) return [];
  const values = input.facts.map((fact) => ({
    org_id: input.orgId,
    workspace_id: input.workspaceId,
    entity_id: fact.entityId,
    attribute: fact.finding.attribute,
    value: JSON.stringify(fact.finding.value),
    value_entity_id: fact.linkEntityId,
    ...buildStatusChange<'live'>({
      status: 'live',
      changedBy: null,
      now: input.now,
    }),
    created_at: input.now,
  }));
  const ids: string[] = [];
  // Sequential: the statements share the transaction's one connection.
  for (const chunk of statementChunks(values)) {
    // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
    const rows = await executor
      .insertInto('brand_facts')
      .values(chunk)
      .returning('id')
      .execute();
    ids.push(...rows.map((row) => row.id));
  }
  return ids;
}

/** The quoted line and whether code found it, or neither. */
function excerptColumns(excerpt: Excerpt | null) {
  return { excerpt: excerpt?.text ?? null, located: excerpt?.located ?? null };
}

/** The columns one evidence row takes from its source. */
function evidenceColumns(source: CandidateSource) {
  const base = {
    origin: sourceOrigin(source),
    capture_id: null as string | null,
    private_url: null as string | null,
    private_sha256: null as string | null,
    private_fetched_at: null as Date | null,
    simulation_run_id: null as string | null,
    attempt_id: null as string | null,
    excerpt: null as string | null,
    located: null as boolean | null,
    provider: null as string | null,
    research_confidence: null as CurrentEvidence['confidence'],
  };
  switch (source.kind) {
    case 'capture':
      return {
        ...base,
        capture_id: source.captureId,
        ...excerptColumns(source.excerpt),
      };
    case 'private':
      return {
        ...base,
        private_url: source.url,
        private_sha256: source.sha256,
        private_fetched_at: new Date(source.fetchedAt),
        ...excerptColumns(source.excerpt),
      };
    case 'research':
      return {
        ...base,
        capture_id: source.captureId,
        excerpt: source.excerpt.text,
        located: source.excerpt.located,
        provider: source.provider,
        research_confidence: source.confidence,
      };
    case 'run':
      return { ...base, simulation_run_id: source.simulationRunId };
    case 'attempt':
      return {
        ...base,
        attempt_id: source.attemptId,
        ...excerptColumns(source.excerpt),
      };
  }
}

/**
 * One evidence row per fact and source; a row the fact already has (the
 * unique index's source columns) is left as it is.
 */
export async function insertEvidence(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly evidence: readonly {
      readonly factId: string;
      readonly source: CandidateSource;
    }[];
    readonly now: Date;
  },
): Promise<void> {
  if (input.evidence.length === 0) return;
  const values = input.evidence.map((row) => ({
    org_id: input.orgId,
    workspace_id: input.workspaceId,
    fact_id: row.factId,
    ...evidenceColumns(row.source),
    created_at: input.now,
  }));
  for (const chunk of statementChunks(values)) {
    // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
    await executor
      .insertInto('brand_fact_evidence')
      .values(chunk)
      .onConflict((conflict) => conflict.doNothing())
      .execute();
  }
}

/**
 * Deletes research's facts, or brings back ones research deleted, in one
 * statement per chunk of ids, each guarded by the status it leaves and by no
 * person having changed it; returns the ids it moved.
 */
export async function moveFactStatuses(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly factIds: readonly string[];
    readonly to: DB['brand_facts']['status'];
    readonly now: Date;
  },
): Promise<string[]> {
  const from = input.to === 'live' ? 'deleted' : 'live';
  const moved: string[] = [];
  for (const chunk of statementChunks(input.factIds.map((id) => ({ id })))) {
    // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
    const rows = await executor
      .updateTable('brand_facts')
      .set(
        buildStatusChange({
          status: input.to,
          changedBy: null,
          now: input.now,
        }),
      )
      .where('org_id', '=', input.orgId)
      .where('workspace_id', '=', input.workspaceId)
      .where(
        'id',
        'in',
        chunk.map(({ id }) => id),
      )
      .where('status', '=', from)
      .where('status_changed_by', 'is', null)
      .returning('id')
      .execute();
    moved.push(...rows.map(({ id }) => id));
  }
  return moved;
}

/** A version's id, taken before its file is written. */
export async function takeVersionId(
  executor: DatabaseExecutor,
): Promise<string> {
  const row = await sql<{ id: string }>`select uuidv7() as id`.execute(
    executor,
  );
  const [first] = row.rows;
  if (first === undefined)
    throw new InvariantViolationError('select uuidv7() returned no row');
  return first.id;
}

export async function insertVersion(
  executor: DatabaseExecutor,
  input: Scope & { readonly versionId: string; readonly now: Date },
): Promise<void> {
  await executor
    .insertInto('brand_vault_versions')
    .values({
      id: input.versionId,
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      created_at: input.now,
    })
    .execute();
}

/** Membership of an immutable version is checked before reading its private bytes. */
export function findVersion(
  executor: DatabaseExecutor,
  scope: Scope,
  versionId: string,
): Promise<{ id: string } | undefined> {
  return executor
    .selectFrom('brand_vault_versions')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', versionId)
    .executeTakeFirst();
}

/** The current version: the newest id (uuidv7 orders by time). */
export async function findCurrentVersionId(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<string | undefined> {
  const row = await executor
    .selectFrom('brand_vault_versions')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.id;
}

/**
 * A page of undeleted workspaces of active organizations on a paid plan that
 * have a published version, by workspace id: the refreshes' read across
 * tenants (agentrail/packages/db/AGENTS.md, the Brand Vault's third exception). Each is
 * handed to a research run that carries both ids on every read and write. A
 * Free organization is left out: its vault is researched only when an Admin
 * asks, within the Free allowance.
 */
export async function pageWorkspacesWithVersion(
  executor: DatabaseExecutor,
  page: { readonly after: string | null; readonly limit: number },
): Promise<Scope[]> {
  let query = executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select(['workspaces.org_id as orgId', 'workspaces.id as workspaceId'])
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .where(databaseHooks(executor)?.automaticResearch ?? sql<boolean>`true`)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('brand_vault_versions')
          .select(sql`1`.as('present'))
          .whereRef('brand_vault_versions.org_id', '=', 'workspaces.org_id')
          .whereRef('brand_vault_versions.workspace_id', '=', 'workspaces.id'),
      ),
    );
  if (page.after !== null)
    query = query.where('workspaces.id', '>', page.after);
  return query.orderBy('workspaces.id').limit(page.limit).execute();
}

/**
 * The `brand_captures` row a capture report wrote for each read result, by
 * URL and hash, keyed `<url> <sha256>`. `brand_captures` has no tenant
 * (agentrail/packages/db/AGENTS.md).
 */
export async function findCaptureIds(
  executor: DatabaseExecutor,
  reads: readonly { readonly url: string; readonly sha256: string }[],
): Promise<Map<string, string>> {
  if (reads.length === 0) return new Map();
  const rows = await executor
    .selectFrom('brand_captures')
    .select(['id', 'url', 'sha256'])
    .where((eb) =>
      eb.or(
        reads.map((read) =>
          eb.and([eb('url', '=', read.url), eb('sha256', '=', read.sha256)]),
        ),
      ),
    )
    .orderBy('fetched_at', 'asc')
    .execute();
  // Ascending, so the newest row for a URL and hash is the one kept.
  return new Map(rows.map((row) => [`${row.url} ${row.sha256}`, row.id]));
}

// ------------------------------------------------------------ the page's reads

/** The fact columns the page shows; who changed it and when stay internal. */
const PAGE_FACT_COLUMNS = [
  'id',
  'entity_id',
  'attribute',
  'value',
  'value_entity_id',
] as const;

export type PageFactRow = Pick<
  Selectable<DB['brand_facts']>,
  (typeof PAGE_FACT_COLUMNS)[number]
>;

/** Every live fact, oldest first. */
export function listPageFacts(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<PageFactRow[]> {
  return executor
    .selectFrom('brand_facts')
    .select(PAGE_FACT_COLUMNS)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('status', '=', 'live')
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}

/** A competitor's live fact and where each of its sources was read. */
interface CompetitorFactRow {
  readonly key: string;
  readonly attribute: string;
  readonly statusChangedBy: string | null;
  readonly evidence: { origin: string }[];
}

/**
 * Each competitor's live facts with where each was read, for the page's one
 * competitor per site (`competitorsGivingWay`).
 */
export async function listCompetitorFacts(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<{ key: string; facts: CompetitorFactRow[] }[]> {
  const rows = await executor
    .selectFrom('brand_facts as fact')
    .innerJoin('brand_entities as entity', (join) =>
      join
        .onRef('entity.org_id', '=', 'fact.org_id')
        .onRef('entity.workspace_id', '=', 'fact.workspace_id')
        .onRef('entity.id', '=', 'fact.entity_id'),
    )
    .leftJoin('brand_fact_evidence as evidence', (join) =>
      join
        .onRef('evidence.org_id', '=', 'fact.org_id')
        .onRef('evidence.workspace_id', '=', 'fact.workspace_id')
        .onRef('evidence.fact_id', '=', 'fact.id'),
    )
    .select([
      'fact.id',
      'fact.attribute',
      'fact.status_changed_by',
      'entity.key',
      'evidence.origin',
    ])
    .where('fact.org_id', '=', scope.orgId)
    .where('fact.workspace_id', '=', scope.workspaceId)
    .where('fact.status', '=', 'live')
    .where('entity.kind', '=', 'competitor')
    .execute();
  const facts = new Map<string, CompetitorFactRow>();
  for (const row of rows) {
    const fact = facts.get(row.id) ?? {
      key: row.key,
      attribute: row.attribute,
      statusChangedBy: row.status_changed_by,
      evidence: [],
    };
    if (row.origin !== null) fact.evidence.push({ origin: row.origin });
    facts.set(row.id, fact);
  }
  const byKey = new Map<string, CompetitorFactRow[]>();
  for (const fact of facts.values()) {
    const list = byKey.get(fact.key) ?? [];
    list.push(fact);
    byKey.set(fact.key, list);
  }
  return [...byKey].map(([key, list]) => ({ key, facts: list }));
}

/** Whether the workspace has the fact, live or deleted. */
export function findFact(
  executor: DatabaseExecutor,
  input: Scope & { readonly factId: string },
): Promise<{ id: string } | undefined> {
  return executor
    .selectFrom('brand_facts')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.factId)
    .executeTakeFirst();
}

/** A fact's sources: the document, when it was read, and the excerpt. */
export function listFactSources(
  executor: DatabaseExecutor,
  input: Scope & { readonly factId: string },
) {
  return executor
    .selectFrom('brand_fact_evidence as evidence')
    .leftJoin('brand_captures as capture', 'capture.id', 'evidence.capture_id')
    .select([
      'evidence.origin',
      'evidence.excerpt',
      'evidence.simulation_run_id',
      'evidence.private_url',
      'evidence.private_fetched_at',
      'capture.url as capture_url',
      'capture.fetched_at as capture_fetched_at',
    ])
    .where('evidence.org_id', '=', input.orgId)
    .where('evidence.workspace_id', '=', input.workspaceId)
    .where('evidence.fact_id', '=', input.factId)
    .orderBy('evidence.created_at')
    .orderBy('evidence.id')
    .execute();
}

/** The workspace's newest run of any trigger, by start time. */
export function findNewestRun(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<
  | Pick<ResearchRunRow, 'id' | 'started_at' | 'ended_at' | 'failure_cause'>
  | undefined
> {
  return (
    executor
      .selectFrom('brand_research_runs')
      .select(['id', 'started_at', 'ended_at', 'failure_cause'])
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      // Discovery's scoped runs show nothing on the page: a failure of ours
      // is never shown to a customer.
      .where('trigger', '<>', 'attempts')
      .orderBy('started_at', 'desc')
      .limit(1)
      .executeTakeFirst()
  );
}

/**
 * What the newest full run read and couldn't: its capture requests' results
 * and its private sources (`[]` while it runs). Undefined before the first
 * full run.
 */
export async function findNewestFullRunDocuments(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<{ results: unknown[]; sources: unknown[] } | undefined> {
  const run = await executor
    .selectFrom('brand_research_runs')
    .select(['id', 'sources'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('trigger', 'in', FULL_RUN_TRIGGERS)
    .orderBy('started_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!run) return undefined;
  return {
    results: await findRunResults(executor, { ...scope, runId: run.id }),
    sources: Array.isArray(run.sources) ? run.sources : [],
  };
}

/**
 * The source documents of the given facts: each fact's evidence with the
 * capture it read, by both predicates. Recommendations' truth check reads
 * whether a capability is sourced on a company surface.
 */
export function findFactSourceUrls(
  executor: DatabaseExecutor,
  scope: Scope,
  factIds: readonly string[],
): Promise<{ fact_id: string; url: string | null; excerpt: string | null }[]> {
  if (factIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('brand_fact_evidence as evidence')
    .leftJoin('brand_captures as capture', 'capture.id', 'evidence.capture_id')
    .select([
      'evidence.fact_id',
      'evidence.excerpt',
      (eb) => eb.fn.coalesce('capture.url', 'evidence.private_url').as('url'),
    ])
    .where('evidence.org_id', '=', scope.orgId)
    .where('evidence.workspace_id', '=', scope.workspaceId)
    .where('evidence.fact_id', 'in', factIds)
    .execute();
}

// ------------------------------------------------------- an Admin's changes

/** The entity, if the workspace has it. */
export function findEntity(
  executor: DatabaseExecutor,
  input: Scope & { readonly entityId: string },
): Promise<Pick<EntityRow, 'id' | 'kind'> | undefined> {
  return executor
    .selectFrom('brand_entities')
    .select(['id', 'kind'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.entityId)
    .executeTakeFirst();
}

/**
 * The workspace's active company entity: one a live fact names, else the
 * newest company entity (matching `buildSnapshot`).
 */
export function findDefaultCompanyEntity(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<Pick<EntityRow, 'id' | 'kind'> | undefined> {
  return executor
    .selectFrom('brand_entities as entity')
    .select(['entity.id', 'entity.kind'])
    .where('entity.org_id', '=', scope.orgId)
    .where('entity.workspace_id', '=', scope.workspaceId)
    .where('entity.kind', '=', 'company')
    .orderBy(
      sql<boolean>`exists (
        select 1 from brand_facts as fact
        where fact.org_id = entity.org_id
          and fact.workspace_id = entity.workspace_id
          and fact.status = 'live'
          and (fact.entity_id = entity.id or fact.value_entity_id = entity.id)
      )`,
      'desc',
    )
    .orderBy('entity.created_at', 'desc')
    .orderBy('entity.id', 'desc')
    .limit(1)
    .executeTakeFirst();
}

/** The entity's row, locked, including the key a competitor's domain is. */
export function lockEntity(
  executor: DatabaseExecutor,
  input: Scope & { readonly entityId: string },
): Promise<Pick<EntityRow, 'id' | 'kind' | 'key'> | undefined> {
  return executor
    .selectFrom('brand_entities')
    .select(['id', 'kind', 'key'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.entityId)
    .forUpdate()
    .executeTakeFirst();
}

/** Whether any live fact still sits on the entity. */
export async function hasLiveFact(
  executor: DatabaseExecutor,
  input: Scope & { readonly entityId: string },
): Promise<boolean> {
  const row = await executor
    .selectFrom('brand_facts')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('entity_id', '=', input.entityId)
    .where('status', '=', 'live')
    .executeTakeFirst();
  return row !== undefined;
}

/** Whether the entity currently holds a live `competes_with` fact (active competitor in snapshots). */
export async function hasLiveCompetesWithFact(
  executor: DatabaseExecutor,
  input: Scope & { readonly entityId: string },
): Promise<boolean> {
  const row = await executor
    .selectFrom('brand_facts')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('entity_id', '=', input.entityId)
    .where('attribute', '=', 'competes_with')
    .where('status', '=', 'live')
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Live facts on the entity, and live facts elsewhere that point at it, locked.
 * A domain change moves both.
 */
export function lockLiveFactsTouchingEntity(
  executor: DatabaseExecutor,
  input: Scope & { readonly entityId: string },
): Promise<PageFactRow[]> {
  return executor
    .selectFrom('brand_facts')
    .select(PAGE_FACT_COLUMNS)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('status', '=', 'live')
    .where((eb) =>
      eb.or([
        eb('entity_id', '=', input.entityId),
        eb('value_entity_id', '=', input.entityId),
      ]),
    )
    .forUpdate()
    .execute();
}

/** Whether the entity already holds this value as a live fact. */
export async function hasLiveValue(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly entityId: string;
    readonly attribute: DB['brand_facts']['attribute'];
    readonly value: Readonly<Record<string, unknown>>;
    readonly linkedEntityId: string | null;
  },
): Promise<boolean> {
  const row = await executor
    .selectFrom('brand_facts')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('entity_id', '=', input.entityId)
    .where('attribute', '=', input.attribute)
    .where(sql<boolean>`value = ${JSON.stringify(input.value)}::jsonb`)
    .where(
      sql<boolean>`value_entity_id is not distinct from ${input.linkedEntityId}::uuid`,
    )
    .where('status', '=', 'live')
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * A deleted row that already holds this value. The unique index keeps it, so
 * a domain change that moves the value back restores the row instead of
 * inserting a second one.
 */
export function findDeletedFact(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly entityId: string;
    readonly attribute: DB['brand_facts']['attribute'];
    readonly value: Readonly<Record<string, unknown>>;
    readonly linkedEntityId: string | null;
  },
): Promise<{ id: string } | undefined> {
  return executor
    .selectFrom('brand_facts')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('entity_id', '=', input.entityId)
    .where('attribute', '=', input.attribute)
    .where(sql<boolean>`value = ${JSON.stringify(input.value)}::jsonb`)
    .where(
      sql<boolean>`value_entity_id is not distinct from ${input.linkedEntityId}::uuid`,
    )
    .where('status', '=', 'deleted')
    .executeTakeFirst();
}

/**
 * A person brings a deleted fact back to live. Used when a domain change
 * returns a value to the entity that already holds it as deleted.
 */
export function restoreDeletedFact(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly factId: string;
    readonly userId: string;
    readonly now: Date;
  },
): Promise<{ id: string } | undefined> {
  return executor
    .updateTable('brand_facts')
    .set(
      buildStatusChange<'live'>({
        status: 'live',
        changedBy: input.userId,
        now: input.now,
      }),
    )
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.factId)
    .where('status', '=', 'deleted')
    .returning('id')
    .executeTakeFirst();
}

/**
 * A person's fact: live, with one evidence row of origin `person` and no
 * source (database design §2.4).
 */
export async function insertPersonFact(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly entityId: string;
    readonly attribute: DB['brand_facts']['attribute'];
    readonly value: Readonly<Record<string, unknown>>;
    readonly linkedEntityId: string | null;
    readonly userId: string;
    readonly now: Date;
  },
): Promise<PageFactRow> {
  const fact = await executor
    .insertInto('brand_facts')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      entity_id: input.entityId,
      attribute: input.attribute,
      value: JSON.stringify(input.value),
      value_entity_id: input.linkedEntityId,
      ...buildStatusChange<'live'>({
        status: 'live',
        changedBy: input.userId,
        now: input.now,
      }),
      created_at: input.now,
    })
    .returning(PAGE_FACT_COLUMNS)
    .executeTakeFirstOrThrow();
  await executor
    .insertInto('brand_fact_evidence')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      fact_id: fact.id,
      origin: 'person',
      created_at: input.now,
    })
    .execute();
  return fact;
}

/** The fact's row, locked, while it is live. */
export function lockLiveFact(
  executor: DatabaseExecutor,
  input: Scope & { readonly factId: string },
): Promise<PageFactRow | undefined> {
  return executor
    .selectFrom('brand_facts')
    .select(PAGE_FACT_COLUMNS)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.factId)
    .where('status', '=', 'live')
    .forUpdate()
    .executeTakeFirst();
}

/**
 * A person deletes a live fact. Research never changes it again, so a value a
 * person deleted is never brought back.
 */
export function deleteFactByPerson(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly factId: string;
    readonly userId: string;
    readonly now: Date;
  },
): Promise<
  { id: string; attribute: DB['brand_facts']['attribute'] } | undefined
> {
  return executor
    .updateTable('brand_facts')
    .set(
      buildStatusChange<'deleted'>({
        status: 'deleted',
        changedBy: input.userId,
        now: input.now,
      }),
    )
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.factId)
    .where('status', '=', 'live')
    .returning(['id', 'attribute'])
    .executeTakeFirst();
}

/** The organization's plan, which decides whether research has an allowance. */
export async function findPlanTier(
  executor: DatabaseExecutor,
  orgId: string,
): Promise<OrganizationPlanTier> {
  return databaseHooks(executor)?.findPlanTier(executor, orgId) ?? 'custom';
}

/**
 * Holds the organization's Free research allowance until the transaction
 * ends, so two Admin requests at once count and record one after the other.
 * An advisory lock, not `for update` on `organizations`: that would wait on
 * every `shareLiveWorkspaceRow` share lock held by the organization's
 * writes and jobs.
 */
export async function lockFreeResearchAllowance(
  executor: DatabaseExecutor,
  orgId: string,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`free-research-allowance:${orgId}`}, 0))`.execute(
    executor,
  );
}

/**
 * The organization's Admin research requests in the current calendar month
 * (UTC), across its workspaces, counted from their audit events, and when the
 * next month starts. The month comes from the database clock, the same one
 * that stamps `audit_events.created_at`, so the two never disagree at
 * midnight UTC.
 */
export async function countResearchRequestsThisMonth(
  executor: DatabaseExecutor,
  input: { readonly orgId: string; readonly action: string },
): Promise<{ used: number; nextMonthStartsAt: Date }> {
  const monthStart = sql<Date>`date_trunc('month', now() at time zone 'utc') at time zone 'utc'`;
  const row = await executor
    .selectFrom('audit_events')
    .select((eb) => [
      eb.fn.countAll<string>().as('used'),
      sql<Date>`(date_trunc('month', now() at time zone 'utc') + interval '1 month') at time zone 'utc'`.as(
        'nextMonthStartsAt',
      ),
    ])
    .where('org_id', '=', input.orgId)
    .where('action', '=', input.action)
    .where('created_at', '>=', monthStart)
    .executeTakeFirstOrThrow();
  return { used: Number(row.used), nextMonthStartsAt: row.nextMonthStartsAt };
}
