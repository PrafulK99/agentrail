'use client';

import { startTransition } from 'react';
import { ChevronDown, LogOut } from 'lucide-react';
import { Avatar, AvatarFallback } from '@agentrail/ui/components/avatar';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { Button } from '@agentrail/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import { useIdentity } from '../../api/context/queries';
import { authCopy } from '../../features/auth/copy';
import { contextCopy } from '../../features/context/copy';
import { settingsCopy } from '../../features/settings/copy';
import { signOutFromBrowser } from '../../lib/auth/sign-out';
import { accountInitial } from './sidebar-chrome';

// The way out of a frame that has no sidebar: the signed-in email, then
// sign out. Setup and organization creation both use it.
export function AccountMenu() {
  const identity = useIdentity();
  const email = identity.data?.email;
  const pending = identity.isPending && email === undefined;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className="h-9 max-w-[260px] gap-2 px-1.5 font-normal"
          aria-label={pending ? settingsCopy.loadingEmail : undefined}
        >
          {pending ? (
            <Skeleton aria-hidden="true" className="size-8 rounded-md" />
          ) : (
            <>
              <Avatar size="sm" className="after:hidden">
                <AvatarFallback>{accountInitial(email ?? '')}</AvatarFallback>
              </Avatar>
              <span className="truncate text-sm">
                {email ?? contextCopy.account}
              </span>
              <ChevronDown
                aria-hidden="true"
                className="size-3.5 text-muted-foreground"
              />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width="account">
        <DropdownMenuLabel className="break-all whitespace-normal">
          {pending ? (
            <span role="status" className="inline-flex">
              <span className="sr-only">{settingsCopy.loadingEmail}</span>
              <Skeleton aria-hidden="true" className="h-4 w-40" />
            </span>
          ) : (
            (email ?? contextCopy.account)
          )}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem
            onSelect={() => startTransition(signOutFromBrowser)}
          >
            <LogOut aria-hidden="true" />
            {authCopy.signOut}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
