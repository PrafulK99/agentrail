import type { SdkSetupPlanRepositoryView } from '@agentrail/contracts';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import { Separator } from '@agentrail/ui/components/separator';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@agentrail/ui/components/sheet';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { useSdkSetupLocalPlan } from '../../api/sdk-setup/queries';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { hasQueuedLocalAttempt } from './repository-attempt';

function CopyText({ value, label }: { value: string; label: string }) {
  return (
    <CopyButton
      value={value}
      labels={{ idle: label, copied: 'Copied', failed: 'Could not copy' }}
    />
  );
}

function Command({
  command,
  copyLabel,
}: {
  command: string;
  copyLabel: string;
}) {
  return (
    <div className="flex items-start justify-between gap-2 rounded-md bg-muted p-2">
      <code
        translate="no"
        className="min-w-0 whitespace-pre-wrap break-all text-xs"
      >
        {command}
      </code>
      <CopyText value={command} label={copyLabel} />
    </div>
  );
}

export function LocalRunnerSheet({
  planId,
  repository,
  open,
  onClose,
  onCloseAutoFocus,
}: {
  planId: string;
  repository: SdkSetupPlanRepositoryView;
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const allowed = open && hasQueuedLocalAttempt(repository.latestAttempt);
  const localPlan = useSdkSetupLocalPlan(planId, repository.id, allowed);
  const instructions =
    localPlan.data?.attemptId === repository.latestAttempt?.id
      ? localPlan.data
      : undefined;

  return (
    <Sheet
      open={allowed}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <SheetContent
        className="w-[calc(100%_-_1.5rem)] sm:max-w-lg"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <SheetHeader className="pr-10">
          <SheetTitle>Local Runner</SheetTitle>
          <SheetDescription className="break-all">
            {repository.fullName}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 overflow-y-auto overscroll-contain px-4 pb-4">
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">Sign in to Agentrail</h3>
            <Command
              command="agentrail login"
              copyLabel="Copy sign-in command"
            />
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">Apply the setup plan</h3>
            <p className="text-muted-foreground">
              Run this from a checkout of the repository.
            </p>
            <Command
              command={`agentrail setup apply --plan ${planId} --repo ${repository.fullName}`}
              copyLabel="Copy apply command"
            />
            <p className="text-muted-foreground">
              The command reads the frozen plan, which contains no secrets. It
              runs your coding agent or prints the instructions, then reports
              the result. Include the pull request link in your report so this
              page can track it.
            </p>
          </section>
          <Separator />
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">Manual instructions</h3>
            <p className="text-muted-foreground">
              Copy these instructions to use with your coding agent or follow
              them yourself.
            </p>
            {localPlan.isError ? (
              <RequestError
                error={localPlan.error}
                message={readFailure(
                  localPlan.error,
                  "Couldn't load the local instructions. Try again.",
                )}
                retry={() => void localPlan.refetch()}
              />
            ) : null}
            {instructions ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <CopyButton
                    value={instructions.instructions}
                    labels={{
                      idle: 'Copy instructions',
                      copied: 'Copied instructions',
                      failed: 'Could not copy instructions',
                    }}
                    labeled={{ text: 'Copy instructions' }}
                  />
                  <p className="text-muted-foreground">
                    Report path{' '}
                    <code translate="no">{instructions.reportPath}</code>
                  </p>
                </div>
                <pre
                  aria-label="Setup instructions"
                  translate="no"
                  tabIndex={0}
                  className="max-h-64 overflow-auto whitespace-pre-wrap wrap-break-word rounded-md bg-muted p-3 text-xs"
                >
                  {instructions.instructions}
                </pre>
              </>
            ) : localPlan.isFetching ? (
              <div role="status" className="flex flex-col gap-2">
                <span className="sr-only">Loading local instructions</span>
                <Skeleton className="h-6 w-40" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : localPlan.isSuccess ? (
              <p role="status" className="text-muted-foreground">
                The local attempt changed. Open its latest command from the
                plan.
              </p>
            ) : null}
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}
