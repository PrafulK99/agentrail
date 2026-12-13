'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type {
  IntegrationConnection,
  IntegrationConnectionList,
  IntegrationProvider,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { toast } from '@agentrail/ui/components/sonner';
import { ArrowRight } from 'lucide-react';
import { cn } from '@agentrail/ui/lib/utils';
import {
  useConnectLink,
  useDisconnectConnection,
} from '../../api/integrations/mutations';
import { useIntegrations } from '../../api/integrations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { useAdvanceSetupMutation } from '../../api/setup/mutations';
import { useSetupProgress } from '../../api/setup/queries';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { OnboardingPreview } from '../../components/layout/onboarding-preview';
import { OnboardingStage } from '../../components/layout/onboarding-stage';
import { CallbackNotice } from '../integrations/callback-notice';
import { integrationsCopy } from '../integrations/copy';
import { setupCopy as copy } from './copy';
import { setupPageGate } from './gate-policy';
import { FramePanel } from './setup-frame';

type Vendor = IntegrationConnectionList['vendors'][number];

const logos: Record<IntegrationProvider, string> = {
  github: '/integrations/github.svg',
  slack: '/integrations/slack.svg',
  linear: '/integrations/linear.svg',
};

export function SetupScreen() {
  const { organization, workspace } = useOrganization();
  return <SetupWorkspace key={`${organization.id}:${workspace.id}`} />;
}

function SetupWorkspace() {
  const router = useRouter();
  const progress = useSetupProgress();
  const decision = setupPageGate(
    !progress.isPending,
    hasBlockingQueryError(progress) ? undefined : progress.data,
  );
  const target = decision.kind === 'redirect' ? decision.to : undefined;
  useEffect(() => {
    if (target) router.replace(target);
  }, [router, target]);
  if (decision.kind === 'unavailable')
    return (
      <FramePanel>
        <RequestError
          error={progress.error}
          message={readFailure(progress.error, copy.unavailable)}
          presentation="blocking"
          retry={() => void progress.refetch()}
        />
      </FramePanel>
    );
  if (decision.kind !== 'show' || progress.data === undefined)
    return (
      <FramePanel>
        <PageLoading label={copy.loading} presentation="summary" />
      </FramePanel>
    );
  return <ToolsScreen />;
}

function ToolsScreen() {
  const router = useRouter();
  const { organization, role } = useOrganization();
  const integrations = useIntegrations();
  const connected: Partial<Record<IntegrationProvider, boolean>> = {};
  for (const vendor of integrations.data?.vendors ?? []) {
    connected[vendor.provider] = vendor.connections.length > 0;
  }
  const admin = role === 'admin';
  const advance = useAdvanceSetupMutation();
  const [selected, setSelected] = useState<IntegrationConnection>();

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (!admin || advance.isPending) return;
        advance.mutate('researching', {
          onSuccess: () => router.push(routes.productHome),
        });
      }}
    >
      <OnboardingStage
        step={copy.step}
        title={copy.title}
        description={copy.subtitle}
        arrive
        preview={
          <OnboardingPreview
            workspaceName={organization.name}
            companyName={organization.name}
            scene="integrations"
            connected={connected}
          />
        }
      >
        <CallbackNotice />
        <SetupTools admin={admin} onDisconnect={setSelected} />
        {advance.isError ? <RequestError error={advance.error} /> : null}
        {admin ? (
          <Button
            type="submit"
            disabled={advance.isPending}
            className="mt-4 h-11 w-full"
          >
            {advance.isPending ? copy.finishing : copy.finish}
            <ArrowRight aria-hidden="true" className="size-4" />
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">{copy.memberFinish}</p>
        )}
      </OnboardingStage>
      <DisconnectTool
        selected={selected}
        onClose={() => setSelected(undefined)}
      />
    </form>
  );
}

function SetupTools({
  admin,
  onDisconnect,
}: {
  admin: boolean;
  onDisconnect: (connection: IntegrationConnection) => void;
}) {
  const integrations = useIntegrations();
  const connect = useConnectLink();
  const vendors = integrations.data?.vendors ?? [];
  const listed = (provider: IntegrationProvider) =>
    vendors.find((vendor) => vendor.provider === provider);
  const shared = {
    admin,
    onDisconnect,
    pendingProvider: connect.isPending ? connect.variables : undefined,
    failedProvider: connect.isError ? connect.variables : undefined,
    connectError: connect.error,
    onConnect: (provider: IntegrationProvider) =>
      connect.mutate(provider, {
        onSuccess: ({ url }) => window.location.assign(url),
      }),
  };

  if (hasBlockingQueryError(integrations)) {
    return (
      <RequestError
        error={integrations.error}
        message={readFailure(integrations.error, integrationsCopy.loadFailed)}
        retry={() => void integrations.refetch()}
      />
    );
  }
  if (integrations.isPending) {
    return (
      <PageLoading label={integrationsCopy.loading} presentation="summary" />
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {integrations.isError ? (
        <RequestError
          error={integrations.error}
          message={readFailure(
            integrations.error,
            integrationsCopy.refreshFailed,
          )}
          presentation="refresh"
          retry={() => void integrations.refetch()}
        />
      ) : null}
      <RecommendedTool vendor={listed('github')} {...shared} />
      <ToolCard vendor={listed('slack')} description={copy.slack} {...shared} />
      <ToolCard
        vendor={listed('linear')}
        description={copy.linear}
        {...shared}
      />
    </div>
  );
}

function DisconnectTool({
  selected,
  onClose,
}: {
  selected: IntegrationConnection | undefined;
  onClose: () => void;
}) {
  const integrations = useIntegrations();
  const disconnect = useDisconnectConnection();
  const vendors = integrations.data?.vendors ?? [];
  const confirming = vendors.some((vendor) =>
    vendor.connections.some((connection) => connection.id === selected?.id),
  );
  return (
    <ConfirmDialog
      open={confirming}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={integrationsCopy.disconnectTitle(selected?.accountName ?? '')}
      description={integrationsCopy.disconnectDescription(
        selected ? integrationsCopy.vendors[selected.provider] : '',
      )}
      confirmLabel={integrationsCopy.disconnect}
      pendingLabel={integrationsCopy.disconnecting}
      cancelLabel={integrationsCopy.cancel}
      pending={disconnect.isPending}
      error={disconnect.error}
      onConfirm={() => {
        if (!selected) return;
        const account = selected.accountName;
        disconnect.mutate(selected.id, {
          onSuccess: (connection) => {
            onClose();
            if (connection.status === 'disconnected') {
              toast.success(integrationsCopy.disconnected(account));
            } else {
              toast.info(integrationsCopy.reconnectedMeanwhile(account));
            }
          },
        });
      }}
    />
  );
}

function RecommendedTool(props: ToolProps) {
  return (
    <ToolCard {...props} description={copy.github} badge={copy.recommended} />
  );
}

type ToolProps = {
  vendor: Vendor | undefined;
  admin: boolean;
  pendingProvider: IntegrationProvider | undefined;
  failedProvider: IntegrationProvider | undefined;
  connectError: unknown;
  onConnect: (provider: IntegrationProvider) => void;
  onDisconnect: (connection: IntegrationConnection) => void;
};

function ToolCard({
  vendor,
  description,
  badge,
  admin,
  pendingProvider,
  failedProvider,
  connectError,
  onConnect,
  onDisconnect,
}: ToolProps & { description: string; badge?: string }) {
  if (!vendor) return null;
  const name = integrationsCopy.vendors[vendor.provider];
  const connection = vendor.connections[0];
  const detail = connection?.accountName ?? description;
  const headingId = `setup-tool-${vendor.provider}`;
  const pending = pendingProvider === vendor.provider;
  const action = toolAction({
    admin,
    available: vendor.available,
    name,
    connection,
    pending,
    onConnect: () => onConnect(vendor.provider),
    onDisconnect,
  });
  const status = connectionStatus(vendor, connection);
  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        'flex min-h-[73px] items-center gap-4 rounded-md px-4 py-3.5',
        badge && 'bg-[var(--color-bg-highlight)]',
      )}
    >
      <div className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-background">
        {/* Same static vendor marks as the Integrations cards. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          alt=""
          src={logos[vendor.provider]}
          width={22}
          height={22}
          className={vendor.provider === 'github' ? 'dark:invert' : undefined}
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 id={headingId} className="text-[15px] leading-[22px] font-medium">
            {name}
          </h2>
          {badge ? (
            <span className="rounded-sm border border-[color-mix(in_srgb,var(--tone-mention-ink)_28%,transparent)] bg-[var(--tone-mention-bg)] px-[7px] py-0.5 text-[11px] leading-4 font-medium text-[var(--tone-mention-ink)]">
              {badge}
            </span>
          ) : null}
          <ToolStatus status={status} name={name} />
        </div>
        <p className="truncate text-[13px] leading-[19px] text-muted-foreground">
          {detail}
        </p>
        {failedProvider === vendor.provider && connectError ? (
          <RequestError error={connectError} />
        ) : null}
      </div>
      {action ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-8 shrink-0 px-3 text-[13px]"
          disabled={action.pending}
          aria-label={action.name}
          onClick={action.onClick}
        >
          {action.label}
        </Button>
      ) : null}
    </section>
  );
}

function toolAction({
  admin,
  available,
  name,
  connection,
  pending,
  onConnect,
  onDisconnect,
}: {
  admin: boolean;
  available: boolean;
  name: string;
  connection: IntegrationConnection | undefined;
  pending: boolean;
  onConnect: () => void;
  onDisconnect: (connection: IntegrationConnection) => void;
}) {
  if (!admin || !available) return undefined;
  if (connection) {
    return {
      label: integrationsCopy.manage,
      name: integrationsCopy.disconnectAccount(connection.accountName),
      pending: false,
      onClick: () => onDisconnect(connection),
    };
  }
  return {
    label: pending ? integrationsCopy.opening : integrationsCopy.connect,
    name: integrationsCopy.connectVendor(name),
    pending,
    onClick: onConnect,
  };
}

function ToolStatus({
  status,
  name,
}: {
  status: 'connected' | 'paused' | 'idle' | 'unavailable';
  name: string;
}) {
  if (status === 'idle') return null;
  if (status === 'unavailable') {
    return <Badge variant="neutral">{copy.notAvailable}</Badge>;
  }
  return (
    <Badge variant={status === 'connected' ? 'success' : 'warning'}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {statusLabel(status, name)}
    </Badge>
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
  if (status === 'unavailable') return integrationsCopy.notAvailable;
  if (status === 'paused') return integrationsCopy.paused(name);
  if (status === 'connected') return integrationsCopy.connected;
  return integrationsCopy.notConnected;
}
