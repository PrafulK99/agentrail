'use client';
import { PageSample } from '../tour/page-sample';
import type { BrandVaultFact } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import { RefreshCw } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  useAddCompetitor,
  useAddVaultFact,
  useChangeCompetitorDomain,
  useDeleteVaultFact,
  useEditVaultFact,
  useRequestVaultResearch,
  useVaultWriteState,
} from '../../api/brand-vault/mutations';
import { useBrandVault, useVaultResearch } from '../../api/brand-vault/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { AddCompetitorDialog } from './competitor-editor';
import { vaultCopy as copy } from './copy';
import { CompetitorDomainDialog } from './domain-editor';
import type { FactActions } from './entity-block';
import { VaultExplorer } from './explorer';
import { FactEditor } from './fact-editor';
import type { VaultEntity } from './model';
import {
  hasUnreadResearch,
  ResearchStatus,
  researchRequestUnavailable,
} from './research';
import { FactSources } from './sources';
import { VaultLoading } from './states';

export function BrandVaultScreen() {
  const real = useBrandVault();
  return (
    <PageSample
      pending={real.isPending}
      empty={real.isSuccess && real.data.entities.length === 0}
    >
      <BrandVaultScreenContent />
    </PageSample>
  );
}

function BrandVaultScreenContent() {
  const { organization, workspace } = useOrganization();
  return <BrandVaultPanel key={`${organization.id}:${workspace.id}`} />;
}

function loadFailurePresentation(data: unknown) {
  return data === undefined ? 'blocking' : 'refresh';
}

function BrandVaultPanel() {
  const { role } = useOrganization();
  const admin = role === 'admin';
  const query = useBrandVault();
  const research = useVaultResearch();
  const add = useAddVaultFact();
  const addCompetitor = useAddCompetitor();
  const edit = useEditVaultFact();
  const changeDomain = useChangeCompetitorDomain();
  const remove = useDeleteVaultFact();
  const rerun = useRequestVaultResearch();
  const writes = useVaultWriteState();
  const disabled = writes.pending || writes.uncertain;
  const [editing, setEditing] = useState<{
    fact?: BrandVaultFact;
    entityId: string;
  }>();
  const keptEditing = useKept(editing);
  const [addingCompetitor, setAddingCompetitor] = useState(false);
  const [sourceFact, setSourceFact] = useState<BrandVaultFact>();
  const keptSource = useKept(sourceFact);
  const [deleting, setDeleting] = useState<BrandVaultFact>();
  const [domainEntity, setDomainEntity] = useState<VaultEntity>();
  const [followedEntityId, setFollowedEntityId] = useState<string>();
  const [confirmResearch, setConfirmResearch] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  function remember(returnTo?: HTMLElement | null) {
    opener.current =
      returnTo ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
  }
  function restoreFocus() {
    if (opener.current?.isConnected) opener.current.focus();
    else heading.current?.focus();
  }
  function closeEditor() {
    setEditing(undefined);
    restoreFocus();
  }
  function openEditor(
    next: { fact?: BrandVaultFact; entityId: string },
    returnTo?: HTMLElement | null,
  ) {
    remember(returnTo);
    add.reset();
    edit.reset();
    setEditing(next);
  }
  const actions: FactActions = {
    admin,
    pending: disabled,
    onEdit: (fact, returnTo) =>
      openEditor({ fact, entityId: fact.entityId }, returnTo),
    onDelete: (fact, returnTo) => {
      remember(returnTo);
      remove.reset();
      setDeleting(fact);
    },
    onSources: (fact, returnTo) => {
      remember(returnTo);
      setSourceFact(fact);
    },
    onAdd: (entityId) => openEditor({ entityId }),
    onEditDomain: (entity, returnTo) => {
      remember(returnTo);
      changeDomain.reset();
      setDomainEntity(entity);
    },
    onAddCompetitor: (returnTo) => {
      remember(returnTo);
      addCompetitor.reset();
      setAddingCompetitor(true);
    },
  };
  const blocked = hasBlockingQueryError(query);
  const empty = isEmptyVault(query.data);
  const researchDisabled = disabled || researchRequestUnavailable(research);
  function askForResearch() {
    remember();
    rerun.reset();
    setConfirmResearch(true);
  }
  const researchInBanner =
    hasUnreadResearch(research) && !hasBlockingQueryError(research);
  const toolbar = admin ? (
    <VaultActions
      researchDisabled={researchDisabled}
      showResearch={!researchInBanner}
      onResearch={askForResearch}
    />
  ) : null;
  const researchDialog = researchDialogCopy(empty);
  const lead = (
    <>
      <h1 ref={heading} tabIndex={-1} className="sr-only outline-none">
        {copy.title}
      </h1>
      <ResearchStatus
        query={research}
        retry={
          admin && !empty
            ? { disabled: researchDisabled, onResearch: askForResearch }
            : undefined
        }
      />
      {writes.error ? (
        <RequestError
          error={writes.error}
          message={writeErrorMessage(writes.error)}
          retry={() => {
            void query.refetch();
            void research.refetch();
          }}
          retryLabel={copy.retry}
        />
      ) : null}
      {query.isError ? (
        <RequestError
          error={query.error}
          presentation={loadFailurePresentation(query.data)}
          retry={() => void query.refetch()}
        />
      ) : null}
    </>
  );
  return (
    <div className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-5 pt-7">
      {query.data && !blocked ? (
        <VaultExplorer
          data={query.data}
          actions={actions}
          lead={lead}
          toolbar={toolbar}
          emptyAction={
            <StartResearch
              admin={admin}
              research={research}
              disabled={researchDisabled}
              onStart={askForResearch}
            />
          }
          followedEntityId={followedEntityId}
          clearFollowedEntity={() => setFollowedEntityId(undefined)}
        />
      ) : query.data === undefined && !blocked ? (
        <VaultLoading>{lead}</VaultLoading>
      ) : (
        lead
      )}
      {query.data && !blocked ? (
        <>
          <HoldOpen open={Boolean(editing) && admin}>
            {keptEditing ? (
              <FactEditor
                open={Boolean(editing) && admin}
                entities={query.data.entities}
                fact={keptEditing.fact}
                selectedEntityId={keptEditing.entityId}
                pending={add.isPending || edit.isPending}
                locked={writes.uncertain}
                error={keptEditing.fact ? edit.error : add.error}
                onClose={closeEditor}
                restoreFocus={restoreFocus}
                onAdd={(input) => add.mutate(input, { onSuccess: closeEditor })}
                onEdit={(fact, input) =>
                  edit.mutate(
                    { factId: fact.id, input },
                    { onSuccess: closeEditor },
                  )
                }
              />
            ) : null}
          </HoldOpen>
          <AddCompetitorDialog
            open={addingCompetitor}
            admin={admin}
            products={query.data.entities.filter(
              (entity) => entity.kind === 'product',
            )}
            pending={addCompetitor.isPending}
            locked={writes.uncertain}
            error={addCompetitor.error}
            onClose={() => {
              setAddingCompetitor(false);
              restoreFocus();
            }}
            restoreFocus={restoreFocus}
            onSave={(input) =>
              addCompetitor.mutate(input, {
                onSuccess: () => {
                  setAddingCompetitor(false);
                  restoreFocus();
                },
              })
            }
          />
          <CompetitorDomainDialog
            entity={domainEntity}
            admin={admin}
            pending={changeDomain.isPending}
            locked={writes.uncertain}
            error={changeDomain.error}
            onClose={() => {
              setDomainEntity(undefined);
              restoreFocus();
            }}
            restoreFocus={restoreFocus}
            onSave={(entityId, domain) =>
              changeDomain.mutate(
                { entityId, domain },
                {
                  onSuccess: (result) => {
                    setFollowedEntityId(result.id);
                    setDomainEntity(undefined);
                    restoreFocus();
                  },
                },
              )
            }
          />
        </>
      ) : null}
      <HoldOpen open={sourceFact !== undefined}>
        {keptSource ? (
          <FactSources
            open={sourceFact !== undefined}
            factId={keptSource.id}
            restoreFocus={restoreFocus}
            onClose={() => {
              setSourceFact(undefined);
              restoreFocus();
            }}
          />
        ) : null}
      </HoldOpen>
      <ConfirmDialog
        open={deleting !== undefined}
        onOpenChange={(open) => {
          if (!open) setDeleting(undefined);
        }}
        title={copy.deleteTitle}
        description={copy.deleteDescription}
        confirmLabel={copy.delete}
        pendingLabel={copy.deleting}
        cancelLabel={copy.cancel}
        pending={remove.isPending}
        confirmDisabled={disabled}
        error={remove.error}
        onConfirm={() => {
          if (deleting)
            remove.mutate(deleting.id, {
              onSuccess: () => {
                setDeleting(undefined);
                restoreFocus();
              },
            });
        }}
        restoreFocus={restoreFocus}
      />
      <ConfirmDialog
        open={confirmResearch}
        onOpenChange={setConfirmResearch}
        title={researchDialog.title}
        description={copy.researchWarning}
        confirmLabel={researchDialog.confirm}
        pendingLabel={copy.requesting}
        cancelLabel={copy.cancel}
        pending={rerun.isPending}
        confirmDisabled={disabled || researchRequestUnavailable(research)}
        error={rerun.error}
        onConfirm={() => {
          if (!research.data) return;
          rerun.mutate(
            { baselineRunId: research.data.newestRun?.id ?? null },
            {
              onSuccess: () => {
                setConfirmResearch(false);
                restoreFocus();
              },
            },
          );
        }}
        restoreFocus={restoreFocus}
      />
    </div>
  );
}

function isEmptyVault(data: { entities: readonly unknown[] } | undefined) {
  return data?.entities.length === 0;
}

/** An empty vault has nothing to research again: it starts its first run. */
function researchDialogCopy(empty: boolean) {
  return empty
    ? { title: copy.confirmStartResearch, confirm: copy.startResearch }
    : { title: copy.confirmResearch, confirm: copy.research };
}

/**
 * An Admin's first research run, offered by the empty vault; a Member reads
 * only. While one is asked for or running, the research status above says
 * so instead.
 */
function StartResearch({
  admin,
  research,
  disabled,
  onStart,
}: {
  admin: boolean;
  research: ReturnType<typeof useVaultResearch>;
  disabled: boolean;
  onStart: () => void;
}) {
  if (
    !admin ||
    research.awaitingStart ||
    research.data?.newestRun?.status === 'running'
  )
    return null;
  return (
    <Button disabled={disabled} onClick={onStart}>
      <RefreshCw data-icon="inline-start" />
      {copy.startResearch}
    </Button>
  );
}

function VaultActions({
  researchDisabled,
  showResearch,
  onResearch,
}: {
  researchDisabled: boolean;
  showResearch: boolean;
  onResearch: () => void;
}) {
  if (!showResearch) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={researchDisabled}
      onClick={onResearch}
    >
      <RefreshCw data-icon="inline-start" />
      {copy.research}
    </Button>
  );
}
