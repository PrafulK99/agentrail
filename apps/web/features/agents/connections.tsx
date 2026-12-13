'use client';

import { useState } from 'react';
import type { ConnectedApp } from '@agentrail/contracts';
import { Bot } from 'lucide-react';
import { AgentConnectionRow } from '@agentrail/ui/components/agent-connection-row';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { toast } from '@agentrail/ui/components/sonner';
import { useDisconnectConnectedApp } from '../../api/agent-access/mutations';
import { useMyConnectedApps } from '../../api/agent-access/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { LoadMore } from '../../components/feedback/load-more';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { dateTime } from '../executions/format';
import { agentsCopy as copy } from './copy';
import { readFailure } from '../../lib/api-error-message';

/** WorkOS's name for the app, or its client ID when WorkOS had none. */
function appLabel(connection: ConnectedApp): string {
  return connection.appName ?? connection.clientId;
}

/** The person's own connections, each of which they can disconnect. */
export function Connections() {
  const connections = useMyConnectedApps();
  const disconnect = useDisconnectConnectedApp();
  const [selected, setSelected] = useState<ConnectedApp | undefined>();
  const rows = connections.data?.pages.flatMap((page) => page.items) ?? [];
  // A disconnect whose reply was lost may still have happened. The list is
  // read again however it ends, and the dialog closes once the app has left
  // it rather than offering a disconnect that can only fail.
  const confirming =
    selected !== undefined && rows.some((row) => row.id === selected.id);

  if (hasBlockingQueryError(connections)) {
    return (
      <RequestError
        error={connections.error}
        message={readFailure(connections.error, copy.connectionsFailed)}
        retry={() => void connections.refetch()}
      />
    );
  }

  const body = connections.isPending ? (
    <div role="status" className="flex w-full max-w-2xl flex-col gap-2">
      <span className="sr-only">{copy.connectionsLoading}</span>
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
    </div>
  ) : (
    rows.map((connection) => (
      <AgentConnectionRow
        key={connection.id}
        className="max-w-2xl"
        icon={<Bot aria-hidden="true" />}
        title={appLabel(connection)}
        description={`${copy.interfaces[connection.interface]} · ${copy.connected} ${dateTime.format(new Date(connection.firstUsedAt))} · ${copy.lastActive} ${dateTime.format(new Date(connection.lastUsedAt))}`}
        action={
          <Button
            type="button"
            variant="danger"
            aria-label={copy.disconnectApp(appLabel(connection))}
            onClick={() => {
              disconnect.reset();
              setSelected(connection);
            }}
          >
            {copy.disconnect}
          </Button>
        }
      />
    ))
  );

  return (
    <div className="flex w-full flex-col gap-3">
      {connections.isError ? (
        <RequestError
          error={connections.error}
          message={readFailure(
            connections.error,
            copy.connectionsRefreshFailed,
          )}
          presentation="refresh"
          retry={() => void connections.refetch()}
        />
      ) : null}
      {!connections.isPending && rows.length === 0 ? (
        <EmptyState
          className="min-h-[280px] py-10"
          illustration={<RaccoonIllustration />}
          title={copy.noConnections}
        />
      ) : (
        <div className="flex w-full flex-col gap-2">{body}</div>
      )}
      <LoadMore
        hasNextPage={connections.hasNextPage}
        isFetchingNextPage={connections.isFetchingNextPage}
        fetchNextPage={connections.fetchNextPage}
        label={copy.more}
        loadingLabel={copy.loadingMore}
      />
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open) setSelected(undefined);
        }}
        title={copy.disconnectTitle(selected ? appLabel(selected) : '')}
        description={copy.disconnectDescription}
        confirmLabel={copy.disconnect}
        pendingLabel={copy.disconnecting}
        cancelLabel={copy.cancel}
        pending={disconnect.isPending}
        error={disconnect.error}
        onConfirm={() => {
          if (!selected) return;
          const app = appLabel(selected);
          disconnect.mutate(selected.id, {
            onSuccess: () => {
              setSelected(undefined);
              toast.success(copy.disconnected(app));
            },
          });
        }}
      />
    </div>
  );
}
