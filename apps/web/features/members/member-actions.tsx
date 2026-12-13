'use client';
import { LogOut, MoreVertical, Trash2, UserRoundCog } from 'lucide-react';
import type {
  OrganizationMemberSummary,
  OrganizationRole,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@agentrail/ui/components/dropdown-menu';
import { memberCopy as copy } from './copy';
export type MemberSelection = {
  member: OrganizationMemberSummary;
  action: 'role' | 'remove';
  role?: OrganizationRole;
};
export function MemberActions({
  member,
  self,
  onSelect,
  onLeave,
  leaveDisabled = false,
  leaveDisabledReason,
}: {
  leaveDisabled?: boolean;
  leaveDisabledReason?: string;
  member: OrganizationMemberSummary;
  self: boolean;
  onSelect: (selection: MemberSelection) => void;
  onLeave: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="kebab"
          aria-label={`${copy.actions}: ${member.email}`}
        >
          <MoreVertical aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width="actions">
        <DropdownMenuGroup>
          {self ? (
            <>
              <DropdownMenuItem
                variant="destructive"
                disabled={leaveDisabled}
                title={leaveDisabledReason}
                onSelect={onLeave}
              >
                <LogOut aria-hidden="true" />
                {copy.leave}
              </DropdownMenuItem>
            </>
          ) : (
            <>
              <DropdownMenuItem
                onSelect={() => onSelect({ member, action: 'role' })}
              >
                <UserRoundCog aria-hidden="true" />
                {copy.changeRole}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => onSelect({ member, action: 'remove' })}
              >
                <Trash2 aria-hidden="true" />
                {copy.remove}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
