'use client';

import { useState, type ReactNode } from 'react';
import type {
  IntegrationConnection,
  IntegrationConnectionList,
} from '@agentrail/contracts';
import { toast } from '@agentrail/ui/components/sonner';
import {
  useConnectLink,
  useDisconnectConnection,
} from '../../api/integrations/mutations';
import { useIntegrations } from '../../api/integrations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { SettingsSection } from '../settings/settings-section';
import { CallbackNotice } from './callback-notice';
import { integrationsCopy as copy } from './copy';
import { VendorCard, type VendorCardActions } from './vendor-card';
import { SlackAlertChannel } from './slack-alert-channel';

/**
 * Slack, Linear and GitHub with their connections. Every member sees them;
 * only an Admin is given Connect and Disconnect.
 */
export function IntegrationsScreen({
  traceSources,
}: {
  traceSources?: ReactNode;
}) {
  const integrations = useIntegrations();
  const { role } = useOrganization();
  const admin = role === 'admin';
  const connect = useConnectLink();
  const disconnect = useDisconnectConnection();
  const [selected, setSelected] = useState<IntegrationConnection>();
  const vendors = integrations.data?.vendors ?? [];
  // A disconnect whose reply was lost may still have happened. The list of
  // live connections is read again however it ends, and the dialog closes
  // once the connection has left it rather than offering a disconnect that
  // can only fail.
  const confirming =
    selected !== undefined &&
    vendors.some((vendor) =>
      vendor.connections.some((connection) => connection.id === selected.id),
    );

  const listed = (provider: 'github' | 'slack' | 'linear') =>
    vendors.find((vendor) => vendor.provider === provider);

  function actionsFor(provider: 'github' | 'slack' | 'linear') {
    if (!admin) return undefined;
    const mine = connect.variables === provider;
    return {
      connecting: connect.isPending && mine,
      connectError: mine ? connect.error : null,
      onConnect: () =>
        connect.mutate(provider, {
          onSuccess: ({ url }) => window.location.assign(url),
        }),
      onDisconnect: (connection: IntegrationConnection) => {
        disconnect.reset();
        setSelected(connection);
      },
    };
  }

  return (
    <>
      <CallbackNotice />
      {hasBlockingQueryError(integrations) ? (
        <RequestError
          error={integrations.error}
          message={readFailure(integrations.error, copy.loadFailed)}
          retry={() => void integrations.refetch()}
        />
      ) : integrations.isPending ? (
        <PageLoading label={copy.loading} presentation="summary" />
      ) : (
        <div className="flex flex-col">
          {integrations.isError ? (
            <RequestError
              error={integrations.error}
              message={readFailure(integrations.error, copy.refreshFailed)}
              presentation="refresh"
              retry={() => void integrations.refetch()}
            />
          ) : null}
          <SettingsSection
            title={copy.groups.codeHosts.title}
            className="md:gap-20"
          >
            <LiveVendor
              vendor={listed('github')}
              actions={actionsFor('github')}
            />
          </SettingsSection>
          <SettingsSection
            title={copy.groups.notifications.title}
            className="md:gap-20"
          >
            <LiveVendor
              vendor={listed('slack')}
              actions={actionsFor('slack')}
            />
            {admin &&
            listed('slack')?.connections.some(
              (connection) => connection.status === 'connected',
            ) === true ? (
              <SlackAlertChannel />
            ) : null}
          </SettingsSection>
          <SettingsSection
            title={copy.groups.issueTrackers.title}
            className="last:border-b md:gap-20"
          >
            <LiveVendor
              vendor={listed('linear')}
              actions={actionsFor('linear')}
            />
          </SettingsSection>
          {traceSources}
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open) setSelected(undefined);
        }}
        title={copy.disconnectTitle(selected?.accountName ?? '')}
        description={copy.disconnectDescription(
          selected ? copy.vendors[selected.provider] : '',
        )}
        confirmLabel={copy.disconnect}
        pendingLabel={copy.disconnecting}
        cancelLabel={copy.cancel}
        pending={disconnect.isPending}
        error={disconnect.error}
        onConfirm={() => {
          if (!selected) return;
          const account = selected.accountName;
          disconnect.mutate(selected.id, {
            onSuccess: (connection) => {
              setSelected(undefined);
              // Another Admin may have connected it again while it was being
              // removed: the API answers with the live connection, which
              // stays.
              if (connection.status === 'disconnected') {
                toast.success(copy.disconnected(account));
              } else {
                toast.info(copy.reconnectedMeanwhile(account));
              }
            },
          });
        }}
      />
    </>
  );
}

function LiveVendor({
  vendor,
  actions,
}: {
  vendor: IntegrationConnectionList['vendors'][number] | undefined;
  actions: VendorCardActions | undefined;
}) {
  if (!vendor) return null;
  return <VendorCard vendor={vendor} actions={actions} />;
}
