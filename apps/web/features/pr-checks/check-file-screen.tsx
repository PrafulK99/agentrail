'use client';

import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import type { PrCheckFileDraft } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { ApiError } from '../../api/errors';
import { usePrCheckFileDraft } from '../../api/pr-checks/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageLoading } from '../../components/feedback/page-loading';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { prCheckFileCopy as copy } from './copy';

// The check file Argus drafts for a repository, ready to copy (product doc
//). The GitHub check run of a repository with no agentrail.yml links
// here.
export function PrCheckFileScreen({
  repository,
}: {
  repository: string | undefined;
}) {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-6 pb-6"
    >
      <Link
        href={routes.prChecks}
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        {copy.allChecks}
      </Link>
      {repository === undefined ? (
        <EmptyState
          className="min-h-[280px] py-10"
          illustration={<RaccoonIllustration />}
          title={copy.noRepository}
          description={copy.noRepositoryHint}
        />
      ) : (
        <StoredDraft repository={repository} />
      )}
    </div>
  );
}

function StoredDraft({ repository }: { repository: string }) {
  const draft = usePrCheckFileDraft(repository);
  if (draft.isPending)
    return <PageLoading label={copy.loading} presentation="summary" />;
  if (hasBlockingQueryError(draft) || !draft.data) {
    // A repository not named as owner/name, or a workspace without GitHub
    // (404), has nothing to retry; the API's own words say which.
    const missing =
      draft.error instanceof ApiError &&
      (draft.error.status === 400 || draft.error.status === 404);
    return (
      <div className="flex flex-col items-start gap-3">
        <RequestError
          error={draft.error}
          message={readFailure(draft.error, copy.unavailable)}
          presentation="blocking"
          {...(missing ? {} : { retry: () => void draft.refetch() })}
        />
        <Button asChild size="sm" variant="secondary">
          <Link href={routes.prChecks}>{copy.allChecks}</Link>
        </Button>
      </div>
    );
  }
  return (
    <>
      {draft.isError ? (
        <RequestError
          error={draft.error}
          message={readFailure(draft.error, copy.refreshFailed)}
          presentation="refresh"
          retry={() => void draft.refetch()}
        />
      ) : null}
      <DraftFile draft={draft.data} />
    </>
  );
}

function DraftFile({ draft }: { draft: PrCheckFileDraft }) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <p className="text-[13px] text-muted-foreground">{draft.repository}</p>
        <h1 className="text-xl font-semibold">{copy.title}</h1>
        <p className="text-sm text-muted-foreground">
          {copy.where(draft.repository)}
        </p>
      </div>
      <div className="overflow-hidden rounded-md border">
        <div className="flex items-center justify-between gap-3 py-3 pr-3 pl-4">
          <h2 className="font-mono text-sm font-medium">{copy.fileName}</h2>
          <CopyButton
            value={draft.text}
            labels={copy.copyLabels}
            labeled={{ text: copy.copyWord }}
          />
        </div>
        <pre
          tabIndex={0}
          aria-label={copy.fileLabel(draft.repository)}
          data-language="yaml"
          className="overflow-auto bg-[var(--color-bg-accent)] px-4 py-3.5 font-mono text-xs leading-4 whitespace-pre-wrap text-[var(--color-text-on-accent)]"
        >
          {draft.text}
        </pre>
      </div>
    </>
  );
}
