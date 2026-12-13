'use client';

import Link from 'next/link';
import { ChevronLeft, ExternalLink } from 'lucide-react';
import type {
  PrCheckBuilds,
  PrCheckChanged,
  PrCheckDetail,
  PrCheckEntryDetail,
  PrCheckEntryResult,
  PrCheckEntryRun,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@agentrail/ui/components/card';
import { DetailItem, DetailList } from '@agentrail/ui/components/detail-list';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { ApiError } from '../../api/errors';
import { usePrCheck } from '../../api/pr-checks/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { ConclusionPill } from './conclusion-pill';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { prCheckDetailCopy as copy, reasonSentence, shortSha } from './copy';

export function PrCheckScreen({ checkId }: { checkId: string }) {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-6 pb-6"
    >
      <StoredCheck checkId={checkId} />
    </div>
  );
}

function StoredCheck({ checkId }: { checkId: string }) {
  const check = usePrCheck(checkId);
  if (check.isPending)
    return <PageLoading label={copy.loading} presentation="summary" />;
  if (hasBlockingQueryError(check) || !check.data) {
    // An id that is not an id (400) or names no check here (404) has nothing
    // to retry; the API's own words say which.
    const missing =
      check.error instanceof ApiError &&
      (check.error.status === 400 || check.error.status === 404);
    return (
      <div className="flex flex-col items-start gap-3">
        <RequestError
          error={check.error}
          message={readFailure(check.error, copy.unavailable)}
          presentation="blocking"
          {...(missing ? {} : { retry: () => void check.refetch() })}
        />
        <Button asChild size="sm" variant="secondary">
          <Link href={routes.prChecks}>{copy.allChecks}</Link>
        </Button>
      </div>
    );
  }
  return (
    <>
      {check.isError ? (
        <RequestError
          error={check.error}
          message={readFailure(check.error, copy.refreshFailed)}
          presentation="refresh"
          retry={() => void check.refetch()}
        />
      ) : null}
      <CheckPage check={check.data} />
    </>
  );
}

function CheckPage({ check }: { check: PrCheckDetail }) {
  const reason = reasonSentence(check);
  return (
    <>
      <Link
        href={routes.prChecks}
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        {copy.allChecks}
      </Link>
      <div className="flex flex-col gap-1">
        <p className="text-[13px] text-muted-foreground">
          {copy.checkedLine(
            check.repository,
            check.prNumber,
            shortSha(check.headSha),
            check.baseRef,
          )}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 text-xl font-semibold">{check.prTitle}</h1>
          <ConclusionPill check={check} />
          <Button asChild size="sm" variant="secondary" className="ml-auto">
            <a
              href={`https://github.com/${check.repository}/pull/${String(check.prNumber)}`}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink aria-hidden="true" />
              {copy.openOnGitHub}
            </a>
          </Button>
        </div>
      </div>
      {check.builds !== null || check.changed !== null ? (
        <DetailList>
          {check.builds ? <Builds check={check} builds={check.builds} /> : null}
          {check.changed ? <Changed changed={check.changed} /> : null}
        </DetailList>
      ) : null}
      {check.entries.length > 0 ? <Entries check={check} /> : null}
      {/* A check that ended without a compared result says why. */}
      {reason ? (
        <div className="flex flex-col items-start gap-3 rounded-md border border-[var(--color-border-subtle)] bg-background p-4 text-sm">
          <p>{reason}</p>
          {check.reason === 'no_check_file' ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={routes.prCheckFile(check.repository)}>
                {copy.draftedFile}
              </Link>
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function buildAddress(
  build: PrCheckBuilds[number]['base'] | PrCheckBuilds[number]['pr'],
) {
  return build.kind === 'live'
    ? build.host
    : build.url.replace(/^https?:\/\//, '');
}

/**
 * Each matched surface's base and PR build, in the same order in both
 * lists. A live base names the commit it deployed, and says so when that is
 * not the commit the PR branched from.
 */
function Builds({
  check,
  builds,
}: {
  check: PrCheckDetail;
  builds: PrCheckBuilds;
}) {
  return (
    <>
      <DetailItem
        label={copy.baseBuild}
        labelTip={
          <InfoTip label={aboutLabel(copy.baseBuild)}>
            {tooltips.prChecks.baseBuild}
          </InfoTip>
        }
      >
        <ul className="flex flex-col gap-1">
          {builds.map(({ base }) => (
            <li key={buildAddress(base)}>
              <span className="font-mono">{buildAddress(base)}</span>{' '}
              <span className="text-muted-foreground">
                (
                {base.kind === 'live'
                  ? copy.liveAt(shortSha(base.sha))
                  : `${check.baseRef} at ${shortSha(check.baseSha)}`}
                )
              </span>
              {base.kind === 'live' && base.sha !== check.baseSha ? (
                <p className="text-[13px] text-muted-foreground">
                  {copy.liveBehind(
                    base.host,
                    shortSha(base.sha),
                    shortSha(check.baseSha),
                  )}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </DetailItem>
      <DetailItem
        label={copy.prBuild}
        labelTip={
          <InfoTip label={aboutLabel(copy.prBuild)}>
            {tooltips.prChecks.prBuild}
          </InfoTip>
        }
      >
        <ul className="flex flex-col gap-1">
          {builds.map(({ pr }) => (
            <li key={buildAddress(pr)}>
              <span className="font-mono">{buildAddress(pr)}</span>{' '}
              <span className="text-muted-foreground">
                ({shortSha(check.headSha)})
              </span>
            </li>
          ))}
        </ul>
      </DetailItem>
    </>
  );
}

/** What changed, before any run (D1): files and names, pages, tools. */
function Changed({ changed }: { changed: PrCheckChanged }) {
  return (
    <DetailItem label={copy.changed}>
      <ul className="flex flex-col gap-2">
        {changed.map((surface) => {
          if (surface.kind === 'package')
            return (
              <li key={`package:${surface.package}`}>
                {copy.packageFiles(surface.package, surface.files.length)}
                <NameList
                  label={copy.added}
                  names={surface.api?.added.map(nameOf) ?? []}
                />
                <NameList
                  label={copy.removed}
                  names={surface.api?.removed.map(nameOf) ?? []}
                />
                <NameList
                  label={copy.changedName}
                  names={surface.api?.changed.map(nameOf) ?? []}
                />
              </li>
            );
          if (surface.kind === 'docs')
            return (
              <li key={`docs:${surface.host}`}>
                {copy.docsPages(surface.host)}
                <NameList
                  label={copy.changedName}
                  names={surface.pages.map((page) => new URL(page).pathname)}
                />
              </li>
            );
          return (
            <li key={`mcp:${surface.host}`}>
              {copy.mcpTools(surface.host)}
              <NameList
                label={copy.added}
                names={surface.tools.added.map((tool) => tool.name)}
              />
              <NameList
                label={copy.removed}
                names={surface.tools.removed.map((tool) => tool.name)}
              />
              <NameList
                label={copy.changedName}
                names={surface.tools.changed.map((tool) => tool.name)}
              />
            </li>
          );
        })}
      </ul>
    </DetailItem>
  );
}

function nameOf(name: { name: string; paths: string[] }) {
  return name.paths[0] ?? name.name;
}

function NameList({ label, names }: { label: string; names: string[] }) {
  if (names.length === 0) return null;
  return (
    <p className="text-[13px]">
      <span className="text-muted-foreground">{label} </span>
      <span className="font-mono">{names.join(', ')}</span>
    </p>
  );
}

const TONES = {
  testing: 'neutral',
  passed: 'success',
  new_in_this_pr: 'error',
  already_failing: 'warning',
  not_tested: 'neutral',
  not_tested_on_base: 'neutral',
  unresolved: 'warning',
} as const satisfies Record<PrCheckEntryResult, string>;

/** One card per entry of the check file, in the file's order (HLD 5). */
function Entries({ check }: { check: PrCheckDetail }) {
  return (
    <section aria-label={copy.entriesLabel}>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {check.entries.map((entry, index) => (
          // The file may list one workflow and agent twice; its place is the key.
          <li key={index} className="flex">
            <EntryCard check={check} entry={entry} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function EntryCard({
  check,
  entry,
}: {
  check: PrCheckDetail;
  entry: PrCheckEntryDetail;
}) {
  return (
    <Card
      size="sm"
      className={
        entry.result === 'new_in_this_pr'
          ? 'w-full ring-[var(--color-border-danger)]'
          : 'w-full'
      }
    >
      <CardHeader>
        <CardTitle>
          {copy.entryName(
            entry.job ?? entry.workflow,
            entry.harness ?? entry.agent,
          )}
        </CardTitle>
        {entry.model === null ? null : (
          <CardDescription className="font-mono">{entry.model}</CardDescription>
        )}
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3 text-[13px]">
        <StatusPill tone={TONES[entry.result]}>
          {copy.results[entry.result](check.baseRef)}
        </StatusPill>
        {entry.result === 'not_tested' ? <p>{copy.notTested}</p> : null}
        {entry.result === 'not_tested_on_base' ? (
          <p>{copy.notTestedOnBase}</p>
        ) : null}
        {entry.problem === null ? null : <p>{copy.problems[entry.problem]}</p>}
        {entry.pr !== null || entry.base !== null ? (
          <dl className="grid w-full grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {entry.pr === null ? null : (
              <>
                <dt className="text-muted-foreground">
                  {copy.thisPr(shortSha(check.headSha))}
                </dt>
                <dd className="tabular-nums">
                  {copy.doneOf(entry.pr.done, entry.pr.counted)}
                </dd>
              </>
            )}
            {entry.base === null ? null : (
              <>
                <dt className="text-muted-foreground">
                  {copy.onBase(check.baseRef, shortSha(check.baseSha))}
                </dt>
                <dd className="tabular-nums">
                  {copy.doneOf(entry.base.done, entry.base.counted)}
                </dd>
              </>
            )}
          </dl>
        ) : null}
        {entry.testRuns.length > 0 ? <EntryRuns runs={entry.testRuns} /> : null}
      </CardContent>
    </Card>
  );
}

/**
 * Every run of the entry, PR build first, each linked to its run page.
 * Steps and tokens are shown and never decide the result.
 */
function EntryRuns({ runs }: { runs: readonly PrCheckEntryRun[] }) {
  const sides = (['b', 'a'] as const).map((side) => ({
    side,
    runs: runs.filter((run) => run.side === side),
  }));
  return (
    <div className="flex w-full flex-col gap-1">
      <p className="font-medium">{copy.runsLabel}</p>
      <ul className="flex flex-col gap-1">
        {sides.flatMap(({ side, runs: sideRuns }) =>
          sideRuns.map((run, index) => (
            <li key={run.id} className="flex flex-wrap gap-x-2 tabular-nums">
              <Link
                href={routes.execution(run.id)}
                className="underline-offset-2 hover:underline"
              >
                {copy.runNumber(copy.sides[side], index)}
              </Link>
              <span className="text-muted-foreground">
                {[
                  run.counted ? copy.counted : copy.notCounted,
                  run.done ? copy.done : copy.notDone,
                  ...(run.steps === null ? [] : [copy.steps(run.steps)]),
                  ...(run.tokens === null
                    ? []
                    : [copy.tokens(tokenCount(run.tokens))]),
                ].join(' · ')}
              </span>
            </li>
          )),
        )}
      </ul>
    </div>
  );
}

function tokenCount(value: number) {
  return value >= 1000 ? `${String(Math.round(value / 1000))}k` : String(value);
}
