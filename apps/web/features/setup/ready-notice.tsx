'use client';

import Link from 'next/link';
import { X } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { useDismissReadyNoticeMutation } from '../../api/setup/mutations';
import { useSetupProgress } from '../../api/setup/queries';
import { RequestError } from '../../components/feedback/request-error';
import { routes } from '../../lib/routes';
import { setupCopy as copy } from './copy';

/**
 * The ready-to-review notice: onboarding is done and nobody in the workspace
 * has closed it. Anyone may close it, for everyone. Brand Vault, workflows
 * and scenarios open those pages. `/scenarios` redirects to Workflows, where
 * the asks live.
 */
export function ReadyNotice() {
  const progress = useSetupProgress();
  const dismiss = useDismissReadyNoticeMutation();
  if (!progress.data?.readyNotice) return null;
  return (
    <div
      role="status"
      className="mb-8 flex flex-wrap items-center justify-between gap-3 rounded-md border px-4 py-3 text-sm"
    >
      <p>
        {copy.readyNoticeLead}{' '}
        <NoticeLink href={routes.brandVault}>
          {copy.readyNoticeBrandVault}
        </NoticeLink>{' '}
        {copy.readyNoticeBrandVaultMeaning}{' '}
        <NoticeLink href={routes.workflows}>
          {copy.readyNoticeWorkflows}
        </NoticeLink>{' '}
        {copy.readyNoticeWorkflowsMeaning} {copy.readyNoticeJoin}{' '}
        <NoticeLink href={routes.scenarios}>
          {copy.readyNoticeScenarios}
        </NoticeLink>{' '}
        {copy.readyNoticeScenariosMeaning} {copy.readyNoticeTail}
      </p>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label={copy.dismissReadyNotice}
        disabled={dismiss.isPending}
        onClick={() => dismiss.mutate()}
      >
        <X aria-hidden="true" className="size-4" />
      </Button>
      {dismiss.isError ? <RequestError error={dismiss.error} /> : null}
    </div>
  );
}

function NoticeLink({ href, children }: { href: string; children: string }) {
  return (
    <Link
      href={href}
      className="underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {children}
    </Link>
  );
}
