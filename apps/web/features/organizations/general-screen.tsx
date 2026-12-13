'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pencil } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useSession } from '@agentrail/web-auth';
import { useForm, type FieldError, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  organizationRenameRequestSchema,
  type OrganizationMemberSummary,
  type OrganizationRenameRequest,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogKeyHint,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import {
  Field,
  FieldError as FieldErrorMessage,
} from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { toast } from '@agentrail/ui/components/sonner';
import { useRenameOrganizationMutation } from '../../api/organizations/mutations';
import { CommandFeedback } from '../../components/feedback/command-feedback';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { commandCopy } from '../../copy/command';
import { logoDevUrl } from '../../lib/logo-dev';
import { useOrganization } from '../../lib/organization-context';
import { contextCopy } from '../context/copy';
import { ProviderCredentialsSection } from '../provider-credentials/provider-credentials-section';
import { LeaveDialog } from './leave-dialog';
import { useLeaveEligibility } from './use-leave-organization';
import { organizationCopy as copy } from './copy';

export function GeneralScreen() {
  const context = useOrganization();
  return (
    <GeneralForm
      key={context.organization.id}
      name={context.organization.name}
    />
  );
}

function GeneralForm({ name }: { name: string }) {
  const { organization, workspace, role } = useOrganization();
  const { user } = useSession();
  const command = useRenameOrganizationMutation(organization.id);
  const eligibility = useLeaveEligibility();
  const admin = role === 'admin';
  const [editing, setEditing] = useState(false);
  const form = useForm<OrganizationRenameRequest>({
    resolver: zodResolver(organizationRenameRequestSchema),
    defaultValues: { name },
  });
  const {
    reset,
    formState: { isDirty, isSubmitting },
  } = form;
  const pending = command.busy || isSubmitting;
  const locked =
    pending ||
    Boolean(command.operation) ||
    command.uncertain ||
    command.awaitingRefresh;
  useEffect(() => {
    if (!isDirty && !locked) reset({ name });
  }, [name, isDirty, locked, reset]);
  const submitted = useRef<OrganizationRenameRequest | null>(null);
  function finish(input: OrganizationRenameRequest) {
    form.reset(input);
    setEditing(false);
    toast.success(copy.saved);
  }
  async function submit(values: OrganizationRenameRequest) {
    const input =
      command.operation || command.uncertain
        ? (submitted.current ?? values)
        : values;
    submitted.current = input;
    const result = await command.submit(input);
    if (result) finish(input);
  }
  async function retryRefresh() {
    const result = await command.retryRefresh();
    if (result && submitted.current) finish(submitted.current);
  }
  function cancel() {
    reset({ name });
    setEditing(false);
  }
  const leaveNote = leaveExplanation({
    admin,
    locked,
    checking: eligibility.checking,
    unavailable: eligibility.unavailable,
    restricted: eligibility.restricted,
    members: eligibility.roster.data,
    userId: user?.id,
  });
  // A save still settling keeps the form open, whatever the person chose.
  const showForm = admin && (editing || locked);
  const domain = workspace.normalizedDomain;
  return (
    <div className="flex flex-col">
      <form
        noValidate
        aria-labelledby="workspace-details"
        onSubmit={(event) => {
          if (!showForm) {
            event.preventDefault();
            return;
          }
          void form.handleSubmit(submit)(event);
        }}
        className="flex flex-col"
      >
        <div className="flex items-center justify-between gap-4 pb-2">
          <h2 id="workspace-details" className="text-sm font-semibold">
            {copy.details}
          </h2>
          {admin && !showForm ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditing(true)}
            >
              <Pencil aria-hidden="true" />
              {copy.editDetails}
            </Button>
          ) : null}
        </div>
        <DetailRow
          label={copy.name}
          htmlFor={showForm ? 'organization-name' : undefined}
        >
          {showForm ? (
            <NameField form={form} locked={locked} />
          ) : (
            <span className="text-sm">{name}</span>
          )}
        </DetailRow>
        <DetailRow label={copy.website}>
          <span className="text-sm">{domain}</span>
        </DetailRow>
        <DetailRow label={copy.logo}>
          <span className="flex size-9 items-center justify-center overflow-hidden rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]">
            <LogoMark
              src={logoDevUrl(domain, 64)}
              name={name}
              className="size-6"
            />
          </span>
        </DetailRow>
        <DetailRow label={copy.roleTitle}>
          <Badge variant="neutral">{contextCopy[role]}</Badge>
        </DetailRow>
        {showForm ? (
          <EditFeedback
            command={command}
            dirty={isDirty}
            pending={pending}
            locked={locked}
            cancel={cancel}
            retry={() => void retryRefresh()}
          />
        ) : null}
      </form>
      <UnsavedNavigation guard={admin && (isDirty || locked)} />
      <WorkspaceSections admin={admin} locked={locked} leaveNote={leaveNote} />
    </div>
  );
}

/** Model provider keys for an Admin, and leaving the workspace. */
function WorkspaceSections({
  admin,
  locked,
  leaveNote,
}: {
  admin: boolean;
  locked: boolean;
  leaveNote: string;
}) {
  const { organization } = useOrganization();
  return (
    <>
      {admin ? (
        <section className="grid grid-cols-1 gap-6 border-b border-[var(--color-border-subtle)] py-7 md:grid-cols-[264px_minmax(0,1fr)] md:gap-x-8">
          <SectionLabel
            id="provider-credentials"
            title={copy.providerKeys}
            hint={copy.providerKeysHint}
          />
          <ProviderCredentialsSection />
        </section>
      ) : null}
      <section className="grid grid-cols-1 gap-6 py-7 md:grid-cols-[264px_minmax(0,1fr)] md:gap-x-8">
        <SectionLabel
          id="leave-workspace"
          title={copy.leave}
          hint={copy.leaveHint(organization.name)}
        />
        <div className="flex flex-col items-start gap-2">
          <LeaveDialog disabled={locked} note={leaveNote} />
          <p className="max-w-md text-xs leading-4 text-muted-foreground">
            {leaveNote}
          </p>
        </div>
      </section>
    </>
  );
}

/** One read-only fact of the workspace, or its field while it is edited. */
function DetailRow({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="grid min-h-14 grid-cols-1 items-center gap-2 border-b border-[var(--color-border-subtle)] py-3 md:grid-cols-[264px_minmax(0,1fr)] md:gap-x-8">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="text-sm text-muted-foreground">
          {label}
        </label>
      ) : (
        <span className="text-sm text-muted-foreground">{label}</span>
      )}
      <div className="flex min-w-0 items-center">{children}</div>
    </div>
  );
}

function EditFeedback({
  command,
  dirty,
  pending,
  locked,
  cancel,
  retry,
}: {
  command: ReturnType<typeof useRenameOrganizationMutation>;
  dirty: boolean;
  pending: boolean;
  locked: boolean;
  cancel: () => void;
  retry: () => void;
}) {
  return (
    <div className="flex flex-col gap-3 border-b border-[var(--color-border-subtle)] py-4">
      {command.error && dirty ? <RequestError error={command.error} /> : null}
      {command.operation || command.uncertain ? (
        <CommandFeedback
          error={undefined}
          pending={Boolean(command.operation)}
          uncertain={command.uncertain}
        />
      ) : null}
      {command.awaitingRefresh ? (
        <RefreshRename command={command} pending={pending} retry={retry} />
      ) : (
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={locked}
            onClick={cancel}
          >
            {copy.cancel}
          </Button>
          <Button size="sm" disabled={pending || !dirty}>
            {saveLabel({
              pending,
              failed: Boolean(command.error),
              checking: Boolean(command.operation) || command.uncertain,
            })}
          </Button>
        </div>
      )}
    </div>
  );
}

function SectionLabel({
  id,
  title,
  hint,
}: {
  id: string;
  title: string;
  hint: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h2 id={id} className="text-sm font-semibold">
        {title}
      </h2>
      <p className="text-[13px] leading-[19px] text-muted-foreground">{hint}</p>
    </div>
  );
}

function NameField({
  form,
  locked,
}: {
  form: UseFormReturn<OrganizationRenameRequest>;
  locked: boolean;
}) {
  const error = form.formState.errors.name;
  const message = nameError(error);
  return (
    <Field data-invalid={Boolean(message)} className="max-w-[484px]">
      <Input
        id="organization-name"
        autoComplete="organization"
        autoFocus
        disabled={locked}
        aria-invalid={Boolean(message)}
        aria-describedby={message ? 'name-error' : undefined}
        {...form.register('name')}
      />
      {message ? (
        <FieldErrorMessage id="name-error">{message}</FieldErrorMessage>
      ) : null}
    </Field>
  );
}

function RefreshRename({
  command,
  pending,
  retry,
}: {
  command: ReturnType<typeof useRenameOrganizationMutation>;
  pending: boolean;
  retry: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-3">
      <p role="status" className="text-[13px] text-muted-foreground">
        {copy.renameRefreshing}
      </p>
      {command.refreshError ? (
        <RequestError
          error={command.refreshError}
          message={readFailure(command.refreshError, copy.renameRefreshFailed)}
        />
      ) : null}
      <Button
        type="button"
        variant="secondary"
        disabled={pending}
        onClick={retry}
      >
        {pending ? copy.refreshingOrganization : copy.finishRename}
      </Button>
    </div>
  );
}

function saveLabel({
  pending,
  failed,
  checking,
}: {
  pending: boolean;
  failed: boolean;
  checking: boolean;
}) {
  if (pending) return copy.saving;
  if (checking) return commandCopy.check;
  if (failed) return copy.tryAgain;
  return copy.saveChanges;
}

function nameError(error: FieldError | undefined) {
  if (!error) return null;
  if (error.type === 'too_big' || error.message?.includes('120'))
    return copy.nameTooLong;
  return copy.invalidName;
}

function leaveExplanation({
  admin,
  locked,
  checking,
  unavailable,
  restricted,
  members,
  userId,
}: {
  admin: boolean;
  locked: boolean;
  checking: boolean;
  unavailable: boolean;
  restricted: boolean;
  members: OrganizationMemberSummary[] | undefined;
  userId: string | undefined;
}) {
  if (locked) return copy.leaveLocked;
  if (!admin) return copy.memberCanLeave;
  if (checking) return copy.checkingLeave;
  if (unavailable) return copy.leaveUnavailable;
  if (restricted) return copy.onlyAdmin;
  const email = otherAdminEmail(members, userId);
  return email ? copy.otherAdmin(email) : copy.memberCanLeave;
}

function otherAdminEmail(
  members: OrganizationMemberSummary[] | undefined,
  userId: string | undefined,
) {
  return members?.find(
    (member) =>
      member.role === 'admin' &&
      member.status === 'active' &&
      member.userId !== userId,
  )?.email;
}

function UnsavedNavigation({ guard }: { guard: boolean }) {
  const router = useRouter();
  const leaveRef = useRef<HTMLButtonElement>(null);
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  useEffect(() => {
    if (!guard) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    function onClick(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[role="dialog"]')) return;
      const anchor = target.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href);
      if (url.origin !== window.location.origin) return;
      if (
        url.pathname === window.location.pathname &&
        url.search === window.location.search
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setPendingHref(`${url.pathname}${url.search}${url.hash}`);
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [guard]);
  return (
    <Dialog
      open={pendingHref !== null}
      onOpenChange={(open) => {
        if (!open) setPendingHref(null);
      }}
    >
      <DialogContent
        presentation="focused"
        className="sm:max-w-[420px]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          leaveRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{copy.leaveWithoutSaving}</DialogTitle>
          <DialogDescription>
            {copy.leaveWithoutSavingDescription}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => setPendingHref(null)}
          >
            {copy.stay}
            <DialogKeyHint action="close" />
          </Button>
          <Button
            ref={leaveRef}
            type="button"
            onClick={() => {
              const href = pendingHref;
              setPendingHref(null);
              if (href) router.push(href);
            }}
          >
            {copy.leavePage}
            <DialogKeyHint action="submit" />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
