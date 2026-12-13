'use client';
import { useRef, useState } from 'react';
import { ChevronsUpDown, Check } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@agentrail/ui/components/dropdown-menu';
import { useOrganization } from '../../lib/organization-context';
import { useOrganizations, useIdentity } from '../../api/context/queries';
import { useOrganizationTransition } from '../../lib/auth/use-organization-transition';
import { contextCopy } from '../../features/context/copy';
import { routes } from '../../lib/routes';
import Link from 'next/link';
import { RequestError } from '../feedback/request-error';
import { ApiError } from '../../api/errors';
import { authCopy } from '../../features/auth/copy';
import { apiCopy } from '../../copy/api';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@agentrail/ui/components/dialog';
import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { logoDevUrl } from '../../lib/logo-dev';
export function OrganizationSwitcher() {
  const { organization, workspace } = useOrganization();
  const list = useOrganizations();
  const identity = useIdentity();
  const transition = useOrganizationTransition();
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const switcherTrigger = useRef<HTMLButtonElement>(null);
  const needsSignIn = isSessionReadError(list.error);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={switcherTrigger}
            variant="ghost"
            size="sm"
            className="h-9 w-full min-w-0 justify-start gap-2.5 px-1.5 text-sm hover:bg-[var(--color-bg-surface-2)] hover:text-sidebar-accent-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            disabled={transition.pending}
            aria-label={contextCopy.chooseWorkspace(workspace.name)}
          >
            <LogoMark
              src={logoDevUrl(workspace.normalizedDomain, 32)}
              name={organization.name}
              className="size-7 rounded-sm"
            />
            <span className="min-w-0 flex-1 truncate text-left text-sidebar-foreground">
              {organization.name}
            </span>
            <ChevronsUpDown
              aria-hidden="true"
              className="size-3.5 text-[var(--color-icon-secondary)]"
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="bottom" width="account">
          <DropdownMenuLabel>{contextCopy.organization}</DropdownMenuLabel>
          {list.isPending ? (
            <div role="status" className="flex flex-col gap-1 px-2 py-2">
              <span className="sr-only">
                {contextCopy.loadingOrganizations}
              </span>
              <Skeleton aria-hidden="true" className="h-8 w-full" />
              <Skeleton aria-hidden="true" className="h-8 w-full" />
              <Skeleton aria-hidden="true" className="h-8 w-4/5" />
            </div>
          ) : null}
          <DropdownMenuGroup>
            {list.data?.pages
              .flatMap((page) => page.items)
              .map((org) => {
                const domain =
                  org.id === organization.id
                    ? workspace.normalizedDomain
                    : org.normalizedDomain;
                return (
                  <DropdownMenuItem
                    key={org.id}
                    aria-current={
                      org.id === organization.id ? 'true' : undefined
                    }
                    disabled={org.id === organization.id || transition.pending}
                    onSelect={() => void transition.switchTo(org.id)}
                  >
                    <LogoMark
                      src={domain ? logoDevUrl(domain, 32) : undefined}
                      name={org.name}
                      className="size-7 rounded-sm"
                    />
                    <span className="min-w-0 flex-1 whitespace-normal wrap-break-word">
                      {org.name}
                    </span>
                    {org.id === organization.id ? (
                      <Check aria-hidden="true" />
                    ) : null}
                  </DropdownMenuItem>
                );
              })}
            {list.hasNextPage ? (
              <DropdownMenuItem
                disabled={list.isFetchingNextPage}
                onSelect={(event) => {
                  event.preventDefault();
                  void list.fetchNextPage();
                }}
              >
                {list.isFetchingNextPage
                  ? contextCopy.loadingMore
                  : contextCopy.more}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuGroup>
          {list.isError && !needsSignIn ? (
            <DropdownMenuGroup>
              <DropdownMenuItem
                disabled={list.isFetching}
                onSelect={(event) => {
                  event.preventDefault();
                  if (list.isFetchNextPageError) void list.fetchNextPage();
                  else void list.refetch();
                }}
              >
                {contextCopy.retryOrganizations}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          ) : null}
          {needsSignIn ? (
            <DropdownMenuGroup>
              <DropdownMenuItem onSelect={() => setRecoveryOpen(true)}>
                {authCopy.login.action}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          ) : null}
          {identity.data?.canCreateOrganization ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem asChild>
                  <Link href={routes.onboardingNew}>{contextCopy.create}</Link>
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          ) : null}
          {list.isError ? (
            <div className="px-2 py-2">
              {needsSignIn ? (
                <SessionReadError />
              ) : (
                <RequestError error={list.error} />
              )}
            </div>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={recoveryOpen} onOpenChange={setRecoveryOpen}>
        <DialogContent
          presentation="focused"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            switcherTrigger.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{authCopy.login.action}</DialogTitle>
            <DialogDescription>{authCopy.login.hint}</DialogDescription>
          </DialogHeader>
          <RequestError error={list.error} />
        </DialogContent>
      </Dialog>
      {transition.pending ? (
        <p role="status" className="text-xs">
          {contextCopy.switching}
        </p>
      ) : null}
      {transition.error ? (
        <p role="alert" className="text-xs">
          {transition.error}
        </p>
      ) : null}
    </div>
  );
}

function SessionReadError() {
  return (
    <div role="alert" className="flex flex-col gap-3 text-[13px]">
      <p>{apiCopy.session}</p>
    </div>
  );
}

function isSessionReadError(error: unknown) {
  return error instanceof ApiError && error.status === 401;
}
