'use client';
import type { ReactNode } from 'react';
import { Link2, MoreVertical, RotateCw, Trash2 } from 'lucide-react';
import type { InvitationSummary } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { invitationCopy } from '../invitations/copy';
import { memberCopy as copy } from './copy';
import { MemberActions, type MemberSelection } from './member-actions';
import { personKey, type PersonRow } from './people-data';

export const PEOPLE_COLUMNS = 4;

export type InvitationSelection = {
  invitation: InvitationSummary;
  action: 'resend' | 'revoke';
};

/**
 * Members and invitations in one table. Agentrail stores no person's name,
 * only the email, so the email is the name. An invited row shows its role as
 * a label: a pending invite's role is fixed (revoke and invite again).
 */
export function PeopleTable({
  rows,
  admin,
  userId,
  onMember,
  onInvitation,
  onCopyLink,
  onLeave,
  leaveDisabled,
  leaveDisabledReason,
  state,
}: {
  rows: readonly PersonRow[];
  admin: boolean;
  userId: string | undefined;
  onMember: (selection: MemberSelection) => void;
  onInvitation: (selection: InvitationSelection) => void;
  onCopyLink: (invitation: InvitationSummary) => void;
  onLeave: () => void;
  leaveDisabled: boolean;
  leaveDisabledReason?: string | undefined;
  // The loading, error or empty row that stands in for the people.
  state?: ReactNode;
}) {
  return (
    <Table aria-label={copy.title} className="table-fixed text-[13px]">
      <TableHeader>
        <TableRow>
          <TableHead>{copy.name}</TableHead>
          <TableHead className="w-[140px]">{copy.role}</TableHead>
          <TableHead className="w-[200px]">{copy.status}</TableHead>
          <TableHead className="w-12">
            <span className="sr-only">{copy.actions}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {state ??
          rows.map((row) => (
            <PersonRecord
              key={personKey(row)}
              row={row}
              admin={admin}
              userId={userId}
              onMember={onMember}
              onInvitation={onInvitation}
              onCopyLink={onCopyLink}
              onLeave={onLeave}
              leaveDisabled={leaveDisabled}
              leaveDisabledReason={leaveDisabledReason}
            />
          ))}
      </TableBody>
    </Table>
  );
}

function PersonRecord({
  row,
  admin,
  userId,
  onMember,
  onInvitation,
  onCopyLink,
  onLeave,
  leaveDisabled,
  leaveDisabledReason,
}: {
  row: PersonRow;
  admin: boolean;
  userId: string | undefined;
  onMember: (selection: MemberSelection) => void;
  onInvitation: (selection: InvitationSelection) => void;
  onCopyLink: (invitation: InvitationSummary) => void;
  onLeave: () => void;
  leaveDisabled: boolean;
  leaveDisabledReason: string | undefined;
}) {
  const invited = row.kind === 'invitation';
  const self = row.kind === 'member' && row.entity.userId === userId;
  return (
    <TableRow className="hover:bg-[var(--color-bg-highlight)]">
      <TableCell className="py-3">
        <div className="flex min-w-0 items-center gap-3">
          <PersonMark email={row.entity.email} invited={invited} />
          <span className="truncate text-sm font-medium">
            {row.entity.email}
          </span>
          {self ? (
            <Badge variant="accent" className="h-[18px] text-[11px]">
              {copy.you}
            </Badge>
          ) : null}
        </div>
      </TableCell>
      <TableCell>
        {invited ? (
          <Badge variant="label">{copy[row.entity.role]}</Badge>
        ) : (
          <span className="text-muted-foreground">{copy[row.entity.role]}</span>
        )}
      </TableCell>
      <TableCell>
        <PersonStatus row={row} />
      </TableCell>
      <TableCell>
        {row.kind === 'member' ? (
          row.entity.status === 'active' && userId && (admin || self) ? (
            <MemberActions
              member={row.entity}
              self={self}
              onSelect={onMember}
              onLeave={onLeave}
              leaveDisabled={leaveDisabled}
              {...(leaveDisabledReason ? { leaveDisabledReason } : {})}
            />
          ) : null
        ) : admin && row.entity.status === 'pending' ? (
          <InvitationMenu
            invitation={row.entity}
            onSelect={onInvitation}
            onCopyLink={onCopyLink}
          />
        ) : null}
      </TableCell>
    </TableRow>
  );
}

function PersonStatus({ row }: { row: PersonRow }) {
  if (row.kind === 'member') {
    return row.entity.status === 'active' ? (
      <StatusPill tone="success">{copy.active}</StatusPill>
    ) : (
      <StatusPill tone="neutral">{copy.inactive}</StatusPill>
    );
  }
  if (row.entity.status !== 'pending')
    return (
      <StatusPill tone="neutral">
        {invitationCopy[row.entity.status]}
      </StatusPill>
    );
  return (
    <span className="flex flex-col items-start gap-0.5">
      <StatusPill tone="warning">{copy.pending}</StatusPill>
      <span className="text-xs text-muted-foreground">
        {copy.expires(expiryLabel(row.entity.expiresAt))}
      </span>
    </span>
  );
}

function PersonMark({ email, invited }: { email: string; invited: boolean }) {
  return (
    <div
      className={
        invited
          ? 'flex size-8 shrink-0 items-center justify-center rounded-md border border-dashed border-[var(--color-border-control)] font-numeric text-[13px] font-semibold text-muted-foreground'
          : 'flex size-8 shrink-0 items-center justify-center rounded-md bg-[var(--color-bg-accent)] font-numeric text-[13px] font-semibold text-[var(--color-text-on-accent)]'
      }
      aria-hidden="true"
    >
      {email.charAt(0).toUpperCase()}
    </div>
  );
}

function InvitationMenu({
  invitation,
  onSelect,
  onCopyLink,
}: {
  invitation: InvitationSummary;
  onSelect: (selection: InvitationSelection) => void;
  onCopyLink: (invitation: InvitationSummary) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="kebab"
          variant="ghost"
          aria-label={`${invitationCopy.actions}: ${invitation.email}`}
        >
          <MoreVertical aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width="actions">
        <DropdownMenuGroup>
          <DropdownMenuItem
            onSelect={() => onSelect({ invitation, action: 'resend' })}
          >
            <RotateCw aria-hidden="true" />
            {invitationCopy.resendInvite}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onCopyLink(invitation)}>
            <Link2 aria-hidden="true" />
            {copy.copyLink}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => onSelect({ invitation, action: 'revoke' })}
          >
            <Trash2 aria-hidden="true" />
            {invitationCopy.revokeInvite}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function expiryLabel(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
  }).format(new Date(value));
}
