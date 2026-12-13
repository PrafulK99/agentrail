'use client';

import { useTour } from '../tour/tour-context';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { AccessReadResponse } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@agentrail/ui/components/popover';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@agentrail/ui/components/sheet';
import { Spinner } from '@agentrail/ui/components/spinner';
import {
  useCredentialSurfaces,
  useTestCredentials,
} from '../../api/run-access/queries';
import {
  useDismissSignUpAsk,
  useStartGettingIn,
} from '../../api/run-access/mutations';
import { RequestError } from '../../components/feedback/request-error';
import { useOrganization } from '../../lib/organization-context';
import { useAccessChecking } from './access-checking';
import { CredentialSheet } from './credential-sheet';
import { reasonLine, signUpAskCopy as copy } from './copy';
import { credentialSurfaces } from './surfaces';

/**
 * The sign-up ask (access LLD 8): when our agent could not get into the
 * product, Admins see a pop-over beside the Setup item, where the Access page
 * lives. Closing it keeps it closed until getting in is refused again. A
 * member never asks for the read, and nothing waits on it.
 */
export function SignUpAsk({ children }: { children: ReactNode }) {
  const tour = useTour();
  const inTour = tour.active;
  const { role } = useOrganization();
  if (inTour || role !== 'admin') return children;
  return <AdminSignUpAsk>{children}</AdminSignUpAsk>;
}

function AdminSignUpAsk({ children }: { children: ReactNode }) {
  const { workspace } = useOrganization();
  const { access, checking, startChecking, stopChecking } = useAccessChecking();
  const [sheetOpen, setSheetOpen] = useState(false);
  const read = access.data;
  const product = workspace.name;

  // Refused, the ask not closed since, and a reason the customer can act on.
  const refusal =
    read?.state === 'refused' &&
    read.showAsk &&
    read.reason !== null &&
    reasonLine(read.reason, product) !== null
      ? { ...read, reason: read.reason }
      : null;
  // The pop-over steps aside while the credential sheet is open over it.
  const open = (checking || refusal !== null) && !sheetOpen;

  return (
    <Popover open={open}>
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      <PopoverContent
        side="right"
        align="end"
        sideOffset={12}
        className="w-[360px] p-0"
        aria-labelledby="sign-up-ask-title"
        // It appears on load without taking the keyboard. The Popover has no
        // onOpenChange, so neither a click elsewhere nor Escape pressed in
        // another field closes it for the workspace; Escape inside it does
        // (see AskBody).
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        {checking && access.isError ? (
          // A failed read stops the check (see useAccess); it says so here
          // rather than spinning on.
          <div className="flex items-start gap-2 py-3 pr-3 pl-4 text-sm">
            <div id="sign-up-ask-title" className="flex-1">
              <RequestError
                error={access.error}
                retry={() => void access.refetch()}
              />
            </div>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={copy.close}
              onClick={stopChecking}
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          </div>
        ) : checking ? (
          <div
            role="status"
            className="flex items-center gap-2.5 py-3 pr-3 pl-4 text-sm text-muted-foreground"
          >
            <Spinner />
            <span id="sign-up-ask-title" className="flex-1">
              {copy.checking}
            </span>
            {/* Hides the check here only; getting in goes on, and the
                Access page shows where it stands. */}
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={copy.close}
              onClick={stopChecking}
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          </div>
        ) : refusal !== null ? (
          // Keyed by the refusal, so an error from an earlier one never
          // shows on a later one.
          <AskBody
            key={`${refusal.reason}:${refusal.surface?.id ?? ''}`}
            read={refusal}
            product={product}
            onAddLogin={() => setSheetOpen(true)}
            onInviteSent={startChecking}
          />
        ) : null}
      </PopoverContent>
      <LoginSheet
        open={sheetOpen}
        surfaceId={read?.surface?.id ?? null}
        onClose={() => setSheetOpen(false)}
        onSaved={startChecking}
      />
    </Popover>
  );
}

function AskBody({
  read,
  product,
  onAddLogin,
  onInviteSent,
}: {
  read: AccessReadResponse & {
    reason: NonNullable<AccessReadResponse['reason']>;
  };
  product: string;
  onAddLogin: () => void;
  onInviteSent: () => void;
}) {
  const dismiss = useDismissSignUpAsk();
  const invite = useStartGettingIn(onInviteSent);
  const pending = dismiss.isPending || invite.isPending;
  const error = dismiss.error ?? invite.error;
  const close = () => {
    if (!pending) dismiss.mutate();
  };
  const shareLogin = read.waysIn.includes('share_login');
  const inviteAddress = read.waysIn.includes('invite_address')
    ? read.inviteAddress
    : null;
  return (
    <div
      className="flex flex-col gap-2 text-sm"
      onKeyDown={(event) => {
        if (event.key === 'Escape') close();
      }}
    >
      <div className="flex items-start gap-2 pt-3.5 pr-3 pl-4">
        <h2 id="sign-up-ask-title" className="flex-1 font-semibold">
          {copy.title(product)}
        </h2>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={copy.close}
          disabled={pending}
          onClick={close}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </div>
      <div className="flex flex-col gap-2 px-4 text-muted-foreground">
        <p className="text-foreground">{reasonLine(read.reason, product)}</p>
        {(read.reason === 'other' || read.reason === 'network_blocked') &&
        read.stoppedBy !== null ? (
          <p>{read.stoppedBy}</p>
        ) : null}
        {shareLogin ? (
          <p>
            {read.surface === null
              ? copy.shareLoginLater
              : copy.shareLogin(product)}
          </p>
        ) : null}
        {inviteAddress !== null ? (
          <>
            <p>{copy.invite(product)}</p>
            <div className="flex items-center gap-2 rounded-md border bg-muted/40 py-1 pr-1 pl-2.5">
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                {inviteAddress}
              </span>
              <CopyButton
                value={inviteAddress}
                labels={copy.copyAddress}
                labeled={{ text: copy.copyWord }}
              />
            </div>
          </>
        ) : null}
        {error ? <RequestError error={error} /> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-1 pb-3.5">
        {/* Getting in refuses only a web app or a sign-up surface, and the
            credential sheet takes a login for both. */}
        {shareLogin && read.surface !== null ? (
          <Button type="button" disabled={pending} onClick={onAddLogin}>
            {copy.addLogin}
          </Button>
        ) : null}
        {inviteAddress !== null ? (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => invite.mutate()}
          >
            {copy.inviteSent}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={close}
        >
          {copy.notNow}
        </Button>
      </div>
    </div>
  );
}

/**
 * The Access page's credential sheet for the refused surface. Its surface and
 * any saved login are read only once it opens, so the product shell's load
 * stays one request; a saved login opens as a replacement.
 */
function LoginSheet({
  open,
  surfaceId,
  onClose,
  onSaved,
}: {
  open: boolean;
  surfaceId: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const keptId = useKept(open ? (surfaceId ?? undefined) : undefined);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open && document.activeElement instanceof HTMLElement)
      opener.current = document.activeElement;
  }, [open]);
  return (
    <HoldOpen open={open}>
      {keptId ? (
        <LoadedLoginSheet
          open={open}
          surfaceId={keptId}
          onClose={onClose}
          onSaved={onSaved}
          restoreFocus={() => opener.current?.focus()}
        />
      ) : null}
    </HoldOpen>
  );
}

function LoadedLoginSheet({
  open,
  surfaceId,
  onClose,
  onSaved,
  restoreFocus,
}: {
  open: boolean;
  surfaceId: string;
  onClose: () => void;
  onSaved: () => void;
  restoreFocus: () => void;
}) {
  const credentials = useTestCredentials();
  const vault = useCredentialSurfaces();
  // The saved login may sit on a later page; the sheet must know it is there
  // to offer replacing it.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = credentials;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  if (!credentials.data || !vault.data || credentials.hasNextPage) {
    const error = credentials.error ?? vault.error;
    return error ? <RequestError error={error} /> : null;
  }
  const saved = credentials.data.pages.flatMap((page) => page.items);
  const surface = credentialSurfaces(vault.data, saved).find(
    (one) => one.id === surfaceId,
  );
  // The refused surface is gone from the Brand Vault (research changed it
  // since the access read): say so in the sheet, which the Admin can close.
  if (!surface)
    return (
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <SheetContent
          className="sm:max-w-lg"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocus();
          }}
        >
          <SheetHeader>
            <SheetTitle>{copy.addLogin}</SheetTitle>
            <SheetDescription>{copy.surfaceGone}</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-4">
            <Button type="button" variant="secondary" onClick={onClose}>
              {copy.close}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    );
  return (
    <CredentialSheet
      open={open}
      surface={surface}
      credential={saved.find((item) => item.surfaceEntityId === surfaceId)}
      onClose={onClose}
      onSaved={onSaved}
      restoreFocus={restoreFocus}
    />
  );
}
