'use client';

import { PageSample } from '../tour/page-sample';
import Link from 'next/link';
import { useContext, useRef, useState } from 'react';
import {
  AppWindow,
  ArrowRight,
  Code,
  Globe,
  KeyRound,
  Network,
  Plus,
  Trash2,
} from 'lucide-react';
import { McpIcon } from '../../components/protocol-icons';
import type {
  BrandEntityKind,
  ManualTestCredential,
  TestCredential,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { toast } from '@agentrail/ui/components/sonner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { useOrganization } from '../../lib/organization-context';
import { errorMessage } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import {
  useCredentialSurfaces,
  useTestCredentials,
} from '../../api/run-access/queries';
import {
  useDeleteManualTestCredential,
  useManualTestCredentials,
} from '../../api/run-access/manual-credentials';
import { hasBlockingQueryError } from '../../api/query-state';
import { CredentialSheet } from './credential-sheet';
import { ManualKeyDialog } from './manual-key-dialog';
import {
  credentialSurfaces,
  credentialKindsForSurface,
  type CredentialSurface,
} from './surfaces';
import { runAccessCopy as copy } from './copy';
import { AccessLoading } from './loading';
import { AccessStateLine } from './access-state-line';
import { AccessCheckingProvider, useAccessChecking } from './access-checking';
import { TourRequestContext } from '../../lib/tour-request-context';

export function RunAccessScreen() {
  const { role } = useOrganization();
  return role === 'admin' ? (
    <AdminRunAccessScreen />
  ) : (
    <RunAccessScreenContent />
  );
}

function AdminRunAccessScreen() {
  const credentials = useTestCredentials();
  const manual = useManualTestCredentials(true);
  const vault = useCredentialSurfaces();
  const { access } = useAccessChecking();
  const empty =
    !access.isError &&
    access.data?.state === 'not_needed' &&
    credentials.data !== undefined &&
    credentials.data.pages.every((page) => page.items.length === 0) &&
    (manual.data?.items.length ?? 0) === 0 &&
    vault.data !== undefined &&
    credentialSurfaces(
      vault.data,
      credentials.data.pages.flatMap((page) => page.items),
    ).length === 0;
  return (
    <PageSample
      pending={
        access.isPending ||
        credentials.isPending ||
        vault.isPending ||
        manual.isPending
      }
      empty={empty}
    >
      <RunAccessScreenContent />
    </PageSample>
  );
}

function RunAccessScreenContent() {
  const sample = useContext(TourRequestContext);
  return sample ? (
    <AccessCheckingProvider>
      <RunAccessPage />
    </AccessCheckingProvider>
  ) : (
    <RunAccessPage />
  );
}

function RunAccessPage() {
  const { organization, workspace, role } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-4 pt-6"
    >
      <h1 className="sr-only">{copy.title}</h1>
      {role === 'admin' ? (
        <>
          <div data-tour="signin" className="empty:hidden">
            <AccessStateLine />
          </div>
          <AdminAccess />
        </>
      ) : (
        <Alert>
          <AlertDescription>{copy.permission}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function AdminAccess() {
  const { access, startChecking } = useAccessChecking();
  const credentials = useTestCredentials();
  const manual = useManualTestCredentials(true);
  const deleteManual = useDeleteManualTestCredential();
  const vault = useCredentialSurfaces();
  const [opened, setOpened] = useState<string | null>(null);
  const [manualDialog, setManualDialog] = useState<
    { open: true; credential: ManualTestCredential | undefined } | undefined
  >();
  const [removingKey, setRemovingKey] = useState<ManualTestCredential>();
  const removeTrigger = useRef<HTMLButtonElement>(null);
  const addKeyTrigger = useRef<HTMLButtonElement>(null);
  const keptRemoving = useKept(removingKey);
  const keptOpened = useKept(opened ?? undefined);
  const keptManualDialog = useKept(manualDialog);
  const opener = useRef<HTMLButtonElement | null>(null);
  const credentialsBlocked = hasBlockingQueryError(credentials);
  const vaultBlocked = hasBlockingQueryError(vault);
  const error = credentialsBlocked
    ? credentials.error
    : vaultBlocked
      ? vault.error
      : (credentials.error ?? vault.error ?? manual.error);
  if (credentialsBlocked || vaultBlocked || !credentials.data || !vault.data) {
    if (error)
      return (
        <Alert variant="error">
          <AlertDescription>
            {errorMessage(error)}
            <Button
              variant="outline"
              onClick={() => {
                void credentials.refetch();
                void vault.refetch();
                void manual.refetch();
              }}
            >
              {copy.retry}
            </Button>
          </AlertDescription>
        </Alert>
      );
    return <AccessLoading />;
  }
  const saved = credentials.data.pages.flatMap((page) => page.items);
  const customKeys = manual.data?.items ?? [];
  const surfaces = credentialSurfaces(vault.data, saved);
  const surfaceRows = surfaces.map((surface) => {
    const credential = saved.find(
      (item) => item.surfaceEntityId === surface.id,
    );
    return {
      surface,
      credential,
      addresslessMcp: isAddresslessMcpServer(
        surface,
        credential,
        credentials.hasNextPage,
      ),
    };
  });
  const addresslessMcpCount = surfaceRows.filter(
    (row) => row.addresslessMcp,
  ).length;
  const groupAddresslessMcp = addresslessMcpCount > 1;
  const visibleSurfaceRows = groupAddresslessMcp
    ? surfaceRows.filter((row) => !row.addresslessMcp)
    : surfaceRows;
  const selected = surfaces.find((surface) => surface.id === opened);
  const keptSurface =
    surfaces.find((surface) => surface.id === keptOpened) ??
    surfaces.find((surface) => surface.id === opened);
  const hasRows = surfaces.length > 0 || customKeys.length > 0;

  return (
    <>
      {hasRows ? (
        <div className="flex items-center justify-end">
          <Button
            ref={addKeyTrigger}
            type="button"
            size="sm"
            variant="secondary"
            onClick={() =>
              setManualDialog({ open: true, credential: undefined })
            }
          >
            <Plus aria-hidden="true" data-icon="inline-start" />
            {copy.addApiKey}
          </Button>
        </div>
      ) : null}
      {error ? (
        <Alert variant="error">
          <AlertDescription>
            {errorMessage(error)}
            <Button
              variant="outline"
              onClick={() => {
                void credentials.refetch();
                void vault.refetch();
                void manual.refetch();
              }}
            >
              {copy.retry}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {!hasRows ? (
        <EmptyState
          className="min-h-[280px] py-10"
          illustration={<RaccoonIllustration />}
          title={copy.empty}
          description={copy.emptyDescription}
          action={
            <div className="flex items-center gap-2">
              <Button asChild variant="secondary">
                <Link href={routes.brandVault}>{copy.reviewSurface}</Link>
              </Button>
              <Button
                ref={addKeyTrigger}
                type="button"
                onClick={() =>
                  setManualDialog({ open: true, credential: undefined })
                }
              >
                <Plus aria-hidden="true" data-icon="inline-start" />
                {copy.addApiKey}
              </Button>
            </div>
          }
        />
      ) : (
        <>
          <Table
            data-tour="account"
            wrapperClassName="rounded-md"
            className="table-fixed text-[13px] [&_th]:h-9 [&_th]:px-4 [&_th]:text-xs [&_td]:px-4"
          >
            <TableHeader>
              <TableRow>
                <TableHead className="w-[22%]">{copy.surface}</TableHead>
                <TableHead className="w-[16%]">{copy.status}</TableHead>
                <TableHead className="w-[19%]">{copy.kind}</TableHead>
                <TableHead>{copy.account}</TableHead>
                <TableHead className="w-36">
                  <span className="sr-only">{copy.actions}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleSurfaceRows.map(({ surface, credential }) => (
                <SurfaceAccessRow
                  key={surface.id}
                  surface={surface}
                  credential={credential}
                  hasMore={credentials.hasNextPage}
                  onOpen={(trigger) => {
                    opener.current = trigger;
                    setOpened(surface.id);
                  }}
                />
              ))}
              {groupAddresslessMcp ? (
                <AddresslessMcpGroupRow count={addresslessMcpCount} />
              ) : null}
              {customKeys.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="whitespace-normal">
                    <div className="flex items-start gap-3">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                        <KeyRound aria-hidden="true" className="size-3.5" />
                      </span>
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="font-medium">{item.name}</span>
                        <span className="break-all font-mono text-xs text-muted-foreground">
                          {item.envVar}
                          {item.targetHosts.length > 0
                            ? ` · ${item.targetHosts.join(', ')}`
                            : ''}
                        </span>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <AccessStatus tone="success">{copy.saved}</AccessStatus>
                  </TableCell>
                  <TableCell>{copy.apiKey}</TableCell>
                  <AccountCell login={null} madeByAgentrail={false} />
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setManualDialog({ open: true, credential: item })
                        }
                      >
                        {copy.editApiKey}
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        size="icon-sm"
                        aria-label={copy.removeApiKey(item.name)}
                        disabled={deleteManual.isPending}
                        onClick={(event) => {
                          removeTrigger.current = event.currentTarget;
                          deleteManual.reset();
                          setRemovingKey(item);
                        }}
                      >
                        <Trash2 aria-hidden="true" className="size-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
      {credentials.hasNextPage ? (
        <Button
          variant="outline"
          disabled={credentials.isFetchingNextPage}
          onClick={() => void credentials.fetchNextPage()}
        >
          {credentials.isFetchingNextPage ? copy.loadingMore : copy.loadMore}
        </Button>
      ) : null}
      <HoldOpen open={selected !== undefined}>
        {keptSurface ? (
          <CredentialSheet
            key={keptSurface.id}
            open={selected !== undefined}
            surface={keptSurface}
            credential={saved.find(
              (item) => item.surfaceEntityId === keptSurface.id,
            )}
            onClose={() => setOpened(null)}
            onSaved={
              access.data?.state === 'refused' &&
              access.data.surface?.id === keptSurface.id
                ? startChecking
                : undefined
            }
            restoreFocus={() => opener.current?.focus()}
          />
        ) : null}
      </HoldOpen>
      <HoldOpen open={removingKey !== undefined}>
        {keptRemoving ? (
          <ConfirmDialog
            open={removingKey !== undefined}
            onOpenChange={(open) => {
              if (!open) setRemovingKey(undefined);
            }}
            title={copy.removeApiKey(keptRemoving.name)}
            description={copy.removeApiKeyDescription}
            confirmLabel={copy.confirmRemoveApiKey}
            pendingLabel={copy.removing}
            cancelLabel={copy.cancel}
            pending={deleteManual.isPending}
            error={deleteManual.error}
            restoreFocus={() => {
              const trigger = removeTrigger.current;
              (trigger?.isConnected ? trigger : addKeyTrigger.current)?.focus();
            }}
            onConfirm={() => {
              if (!removingKey) return;
              deleteManual.mutate(removingKey.id, {
                onSuccess: () => {
                  setRemovingKey(undefined);
                  toast.success(copy.removedApiKey(removingKey.name));
                },
              });
            }}
          />
        ) : null}
      </HoldOpen>
      <HoldOpen open={manualDialog !== undefined}>
        {keptManualDialog ? (
          <ManualKeyDialog
            key={keptManualDialog.credential?.id ?? 'new'}
            open={manualDialog !== undefined}
            credential={keptManualDialog.credential}
            onClose={() => setManualDialog(undefined)}
          />
        ) : null}
      </HoldOpen>
    </>
  );
}

function isAddresslessMcpServer(
  surface: CredentialSurface,
  credential: TestCredential | undefined,
  hasMore: boolean,
) {
  return (
    !credential &&
    !hasMore &&
    surface.kind === 'mcp_server' &&
    surface.host === null &&
    surface.address === null
  );
}

function AddresslessMcpGroupRow({ count }: { count: number }) {
  return (
    <TableRow data-slot="addressless-mcp-group">
      <TableCell className="h-[60px] whitespace-normal">
        <div className="flex items-center gap-3">
          <span className="flex size-7 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
            <McpIcon aria-hidden="true" className="size-3.5" />
          </span>
          <div className="min-w-0">
            <div className="font-semibold text-muted-foreground">
              {copy.addresslessMcpServers(count)}
            </div>
            <div className="text-xs text-muted-foreground">
              {copy.hostNotSet}
            </div>
          </div>
        </div>
      </TableCell>
      <TableCell className="text-muted-foreground">
        <AccessStatus tone="neutral">{copy.noAddress}</AccessStatus>
      </TableCell>
      <TableCell className="whitespace-normal text-muted-foreground">
        {copy.loginOrKey}
      </TableCell>
      <TableCell className="whitespace-normal text-muted-foreground">
        {copy.setAddressFirst}
      </TableCell>
      <TableCell className="text-right">
        <Button asChild variant="outline" size="sm">
          <Link href={routes.brandVault}>
            {copy.brandVault}
            <ArrowRight data-icon="inline-end" aria-hidden="true" />
          </Link>
        </Button>
      </TableCell>
    </TableRow>
  );
}

function SurfaceAccessRow({
  surface,
  credential,
  hasMore,
  onOpen,
}: {
  surface: CredentialSurface;
  credential: TestCredential | undefined;
  hasMore: boolean;
  onOpen: (trigger: HTMLButtonElement) => void;
}) {
  const kinds = credentialKindsForSurface(surface.kind);
  const needsAddress = isAddresslessMcpServer(surface, credential, hasMore);
  const { status, tone } = surfaceStatus(
    kinds,
    credential,
    hasMore,
    needsAddress,
  );
  const loginType = surfaceLoginType(kinds);
  const action =
    kinds.length === 0 ? copy.manage : credential ? copy.replace : copy.add;
  const Icon = surfaceIcons[surface.kind] ?? Network;
  return (
    <TableRow>
      <TableCell className="h-[60px] whitespace-normal">
        <div className="flex items-center gap-3">
          <span className="flex size-7 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
            <Icon aria-hidden="true" className="size-3.5" />
          </span>
          <div className="min-w-0">
            <div className="font-semibold break-words">{surface.name}</div>
            <div className="text-xs break-all text-muted-foreground">
              {surface.host ?? surface.address ?? copy.hostNotSet}
            </div>
          </div>
        </div>
      </TableCell>
      <TableCell>
        <AccessStatus tone={tone}>{status}</AccessStatus>
      </TableCell>
      <TableCell className="whitespace-normal">{loginType}</TableCell>
      {needsAddress ? (
        <TableCell className="whitespace-normal text-muted-foreground">
          {copy.setAddressFirst}
        </TableCell>
      ) : (
        <AccountCell
          login={credential?.login ?? null}
          madeByAgentrail={credential?.agentrailAccount ?? false}
        />
      )}
      <TableCell className="text-right">
        {needsAddress ? (
          <Button asChild variant="outline" size="sm">
            <Link href={routes.brandVault}>
              {copy.brandVault}
              <ArrowRight data-icon="inline-end" aria-hidden="true" />
            </Link>
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={hasMore}
            onClick={(event) => onOpen(event.currentTarget)}
          >
            {action}
            <ArrowRight data-icon="inline-end" aria-hidden="true" />
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

function surfaceLoginType(kinds: ReturnType<typeof credentialKindsForSurface>) {
  if (kinds.length > 1) return copy.loginOrKey;
  if (kinds[0] === 'api_key') return copy.apiKey;
  return kinds[0] === 'login' ? copy.login : copy.unsupportedKind;
}

function surfaceStatus(
  kinds: ReturnType<typeof credentialKindsForSurface>,
  credential: TestCredential | undefined,
  hasMore: boolean,
  needsAddress: boolean,
) {
  if (credential) {
    return kinds.some((kind) => kind === credential.kind)
      ? ({ status: copy.saved, tone: 'success' } as const)
      : ({ status: copy.doesNotMatch, tone: 'warning' } as const);
  }
  const status = hasMore
    ? copy.loadingMore
    : needsAddress
      ? copy.noAddress
      : copy.noCredential;
  return { status, tone: 'neutral' } as const;
}

/** The account a login signs in as; one our agent made carries the mark. */
function AccountCell({
  login,
  madeByAgentrail,
}: {
  login: string | null;
  madeByAgentrail: boolean;
}) {
  return (
    <TableCell className="whitespace-normal">
      <div className="flex flex-col items-start gap-1.5">
        <span
          className="max-w-full truncate font-mono text-xs"
          title={login ?? undefined}
        >
          {login ?? copy.noAccount}
        </span>
        {madeByAgentrail ? (
          <Badge variant="accent">{copy.madeByAgentrail}</Badge>
        ) : null}
      </div>
    </TableCell>
  );
}

const surfaceIcons: Partial<Record<BrandEntityKind, typeof Network>> = {
  api: Code,
  mcp_server: McpIcon,
  web_app: AppWindow,
  sign_up: Globe,
};

function AccessStatus({
  tone,
  children,
}: {
  tone: 'success' | 'warning' | 'neutral';
  children: string;
}) {
  return (
    <StatusPill tone={tone} className="bg-transparent px-0">
      {children}
    </StatusPill>
  );
}
