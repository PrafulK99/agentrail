'use client';

import type {
  IntegrationConnection,
  IntegrationConnectionList,
} from '@agentrail/contracts';
import { integrationsCopy as copy } from './copy';
import { IntegrationRow } from './integration-row';

type Vendor = IntegrationConnectionList['vendors'][number];

const logos: Record<Vendor['provider'], string> = {
  github: '/integrations/github.svg',
  slack: '/integrations/slack.svg',
  linear: '/integrations/linear.svg',
};

// What an Admin can do on the card. A Member gets none of it, so the card
// shows the same connection with no buttons.
export type VendorCardActions = {
  connecting: boolean;
  connectError: unknown;
  onConnect: () => void;
  onDisconnect: (connection: IntegrationConnection) => void;
};

/** One vendor and the workspace's live connection to it. */
export function VendorCard({
  vendor,
  actions,
}: {
  vendor: Vendor;
  actions: VendorCardActions | undefined;
}) {
  const name = copy.vendors[vendor.provider];
  const connection = vendor.connections[0];
  const status = connectionStatus(vendor, connection);
  const action = cardAction(name, connection, actions, vendor.available);
  return (
    <IntegrationRow
      id={vendor.provider}
      icon={
        <img
          alt=""
          src={logos[vendor.provider]}
          width={24}
          height={24}
          className={vendor.provider === 'github' ? 'dark:invert' : undefined}
        />
      }
      name={name}
      detail={connection?.accountName ?? copy.vendorHints[vendor.provider]}
      status={status}
      statusLabel={statusLabel(status, name)}
      {...(action === undefined ? {} : { action })}
      {...(actions?.connectError == null
        ? {}
        : { error: actions.connectError })}
    />
  );
}

function connectionStatus(
  vendor: Vendor,
  connection: IntegrationConnection | undefined,
): 'connected' | 'paused' | 'idle' | 'unavailable' {
  if (!vendor.available) return 'unavailable';
  if (connection === undefined) return 'idle';
  if (connection.status === 'paused') return 'paused';
  return 'connected';
}

function statusLabel(
  status: 'connected' | 'paused' | 'idle' | 'unavailable',
  name: string,
) {
  if (status === 'unavailable') return copy.notAvailable;
  if (status === 'paused') return copy.paused(name);
  if (status === 'connected') return copy.connected;
  return copy.notConnected;
}

function cardAction(
  name: string,
  connection: IntegrationConnection | undefined,
  actions: VendorCardActions | undefined,
  available: boolean,
) {
  if (actions === undefined || !available) return undefined;
  if (connection) {
    return {
      label: copy.manage,
      accessibleName: copy.disconnectAccount(connection.accountName),
      pending: false,
      onClick: () => actions.onDisconnect(connection),
    };
  }
  return {
    label: actions.connecting ? copy.opening : copy.connect,
    accessibleName: copy.connectVendor(name),
    pending: actions.connecting,
    onClick: actions.onConnect,
  };
}
