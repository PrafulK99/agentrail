'use client';
import { Copy } from 'lucide-react';
import { formatInviteCode } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { toast } from '@agentrail/ui/components/sonner';
import { useCreateMyInviteCode } from '../../api/invite-codes/mutations';
import { useMyInviteCode } from '../../api/invite-codes/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { settingsCopy as copy } from './copy';

/** The person's own invite code, to share with whoever they want to bring. */
export function InviteCode() {
  const mine = useMyInviteCode();
  const create = useCreateMyInviteCode();
  if (mine.isPending)
    return (
      <>
        <span className="sr-only">{copy.loadingInviteCode}</span>
        <Skeleton aria-hidden="true" className="h-8 w-48" />
      </>
    );
  if (hasBlockingQueryError(mine) || !mine.data)
    return (
      <RequestError error={mine.error} retry={() => void mine.refetch()} />
    );
  const inviteCode = mine.data.inviteCode;
  if (!inviteCode)
    return (
      <>
        <Button
          size="sm"
          variant="secondary"
          disabled={create.isPending}
          onClick={() => create.mutate()}
        >
          {create.isPending ? copy.creatingInviteCode : copy.createInviteCode}
        </Button>
        {create.error ? (
          <p role="alert" className="text-body-sm text-destructive">
            {writeErrorMessage(create.error)}
          </p>
        ) : null}
      </>
    );
  const shown = formatInviteCode(inviteCode.code);
  function copyCode() {
    void navigator.clipboard.writeText(shown).then(
      () => toast.success(copy.inviteCodeCopied),
      () => toast.error(copy.inviteCodeCopyFailed),
    );
  }
  return (
    <>
      <div className="flex items-center gap-3">
        <code className="font-mono text-title font-semibold tracking-wider">
          {shown}
        </code>
        <Button size="sm" variant="secondary" onClick={copyCode}>
          <Copy aria-hidden="true" />
          {copy.copyInviteCode}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {copy.inviteCodeRedemptions(inviteCode.redemptionCount)}
      </p>
    </>
  );
}
