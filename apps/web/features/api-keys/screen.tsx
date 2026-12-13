'use client';

import { useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type { ApiKeySummary } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { HoldOpen } from '@agentrail/ui/components/held-open';
import { ReadOnlyNote } from '@agentrail/ui/components/read-only-note';
import { toast } from '@agentrail/ui/components/sonner';
import { useRevokeApiKeyMutation } from '../../api/api-keys/mutations';
import { useApiKeysQuery } from '../../api/api-keys/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { ApiKeysTable } from './api-keys-table';
import { apiKeysCopy as copy } from './copy';
import { CreateApiKeyDialog } from './create-api-key-dialog';
import { deriveApiKeyStatus, sortApiKeys } from './model';

export function ApiKeysScreen() {
  const { organization, workspace, role } = useOrganization();
  const admin = role === 'admin';
  const workspaceName = workspace.name;

  if (!admin) {
    return (
      <div className="flex min-w-0 flex-col gap-5">
        <h1 className="sr-only">{copy.title}</h1>
        <ReadOnlyNote>{copy.adminOnly}</ReadOnlyNote>
      </div>
    );
  }

  return (
    <AdminApiKeysView
      key={`${organization.id}:${workspace.id}`}
      workspaceName={workspaceName}
    />
  );
}

function AdminApiKeysView({ workspaceName }: { workspaceName: string }) {
  const keys = useApiKeysQuery();
  const revoke = useRevokeApiKeyMutation();
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<ApiKeySummary>();
  const opener = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const items = keys.data ? sortApiKeys(keys.data.items) : [];
  // A revoke whose reply was lost may still have succeeded. Close the dialog
  // once the key is no longer active on refresh.
  const confirming =
    selected !== undefined &&
    items.some(
      (item) =>
        item.id === selected.id && deriveApiKeyStatus(item) === 'active',
    );

  function remember(trigger: HTMLElement | null) {
    opener.current = trigger;
  }

  function restoreFocus() {
    const target = opener.current;
    opener.current = null;
    if (target && target.isConnected) {
      target.focus();
    } else {
      headingRef.current?.focus();
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex items-center justify-end gap-2">
        <h1 ref={headingRef} tabIndex={-1} className="sr-only outline-none">
          {copy.title}
        </h1>
        <Button
          type="button"
          size="sm"
          onClick={(event) => {
            remember(event.currentTarget);
            setCreateOpen(true);
          }}
        >
          <Plus aria-hidden="true" />
          {copy.createButton}
        </Button>
      </div>

      {hasBlockingQueryError(keys) ? (
        <RequestError
          presentation="blocking"
          error={keys.error}
          message={readFailure(keys.error, copy.loadFailed)}
          retry={() => void keys.refetch()}
        />
      ) : (
        <>
          {keys.isError ? (
            <RequestError
              presentation="refresh"
              error={keys.error}
              message={readFailure(keys.error, copy.refreshFailed)}
              retry={() => void keys.refetch()}
            />
          ) : null}
          <ApiKeysTable
            items={items}
            loading={keys.isPending}
            onCreate={(trigger) => {
              remember(trigger);
              setCreateOpen(true);
            }}
            onRevoke={(apiKey, trigger) => {
              remember(trigger);
              revoke.reset();
              setSelected(apiKey);
            }}
          />
        </>
      )}

      <HoldOpen open={createOpen}>
        <CreateApiKeyDialog
          open={createOpen}
          workspaceName={workspaceName}
          onClose={() => setCreateOpen(false)}
          restoreFocus={restoreFocus}
        />
      </HoldOpen>

      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open) setSelected(undefined);
        }}
        title={copy.revokeTitle(selected?.name ?? '')}
        description={copy.revokeDescription}
        confirmLabel={copy.revoke}
        pendingLabel={copy.revoking}
        cancelLabel={copy.cancel}
        pending={revoke.isPending}
        error={revoke.error}
        restoreFocus={restoreFocus}
        onConfirm={() => {
          if (!selected) return;
          const keyName = selected.name;
          revoke.mutate(selected.id, {
            onSuccess: () => {
              setSelected(undefined);
              toast.success(copy.revokedToast(keyName));
            },
          });
        }}
      />
    </div>
  );
}
