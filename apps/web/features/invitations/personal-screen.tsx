'use client';
import { useRef, useState, type RefObject } from 'react';
import type { PendingInvitationListResponse } from '@agentrail/contracts';
import { hasBlockingQueryError } from '../../api/query-state';
import Link from 'next/link';
import { Button } from '@agentrail/ui/components/button';
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
  TableFooter,
} from '@agentrail/ui/components/table';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { PagePanel } from '@agentrail/ui/components/page-panel';
import { RequestError } from '../../components/feedback/request-error';
import { PageHeader } from '../../components/layout/page-header';
import { routes } from '../../lib/routes';
import { usePersonalInvitations } from '../../api/invitations/queries';
import { InvitationAction } from './invitation-action';
import { invitationCopy as copy } from './copy';
import { readFailure } from '../../lib/api-error-message';

type IncomingInvitation = PendingInvitationListResponse['items'][number];

type InvitationQueries = ReturnType<typeof usePersonalInvitations>;
type InvitationsView = ReturnType<typeof invitationsView>;

function invitationsView({ query, identity }: InvitationQueries) {
  const blocked =
    hasBlockingQueryError(identity) || hasBlockingQueryError(query);
  const invitations = blocked
    ? []
    : (query.data?.pages.flatMap((page) => page.items) ?? []);
  const pending = !blocked && (identity.isPending || query.isPending);
  const listed = invitations.length > 0;
  return {
    blocked,
    invitations,
    pending,
    listed,
    empty: !listed && !pending && !blocked,
  };
}

// `page` renders inside the product shell for someone in an organization;
// `panel` is the entry frame for someone who belongs to none yet.
export function PersonalInvitationsScreen({
  presentation,
}: {
  presentation: 'page' | 'panel';
}) {
  const queries = usePersonalInvitations();
  const heading = useRef<HTMLHeadingElement>(null);
  const view = invitationsView(queries);
  const body = (
    <InvitationsBody
      queries={queries}
      view={view}
      inShell={presentation === 'page'}
      heading={heading}
    />
  );
  if (presentation === 'page')
    return (
      <div className="flex flex-col">
        <PageHeader
          title={copy.personalTitle}
          description={
            view.empty ? copy.personalEmpty : copy.personalDescription
          }
          headingRef={heading}
        />
        {body}
      </div>
    );
  return (
    <PagePanel
      title={copy.personalTitle}
      {...panelDescription(view)}
      headingRef={heading}
      width={view.listed ? 'content' : 'form'}
      {...(view.listed
        ? {
            footer: (
              <Button size="sm" asChild variant="secondary">
                <Link href={routes.home}>{copy.checkAccess}</Link>
              </Button>
            ),
          }
        : {})}
    >
      {body}
    </PagePanel>
  );
}

function panelDescription(view: InvitationsView) {
  if (view.listed) return { description: copy.personalDescription };
  return view.empty ? { description: copy.personalEmpty } : {};
}

function InvitationsBody({
  queries: { query, identity },
  view,
  inShell,
  heading,
}: {
  queries: InvitationQueries;
  view: InvitationsView;
  inShell: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const [selected, setSelected] = useState<IncomingInvitation>();
  const [open, setOpen] = useState(false);
  return (
    <>
      {identity.isError ? (
        <RequestError
          error={identity.error}
          retry={() => void identity.refetch()}
        />
      ) : null}
      {!hasBlockingQueryError(identity) && query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(query.error, copy.personalUnavailable)}
          retry={() => void query.refetch()}
        />
      ) : null}
      {view.pending ? (
        <div role="status" className="flex flex-col gap-3">
          <span className="sr-only">{copy.personalLoading}</span>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : null}
      {view.listed ? (
        <p className="text-[13px] text-pretty text-muted-foreground">
          {copy.emailOnly}
        </p>
      ) : view.empty ? (
        <p className="text-[13px] text-pretty leading-relaxed text-muted-foreground">
          {copy.emailOnly}
        </p>
      ) : null}
      {/* Someone already inside the shell has access; the entry frame offers
          the way to it. */}
      {view.listed || inShell ? null : (
        <Button asChild className="w-full">
          <Link href={routes.home}>{copy.checkAccess}</Link>
        </Button>
      )}
      {view.listed ? (
        <PersonalInvitationList
          invitations={view.invitations}
          footer={
            query.hasNextPage ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void query.fetchNextPage()}
                disabled={query.isFetchingNextPage}
              >
                {copy.more}
              </Button>
            ) : undefined
          }
          select={(invitation) => {
            setSelected(invitation);
            setOpen(true);
          }}
        />
      ) : null}
      {selected ? (
        <InvitationAction
          key={selected.id}
          invitation={selected}
          action="decline"
          open={open}
          onOpenChange={setOpen}
          trigger={null}
          restoreFocus={() => {
            if (heading.current) heading.current.focus();
          }}
        />
      ) : null}
    </>
  );
}

function PersonalInvitationList({
  invitations,
  select,
  footer,
}: {
  footer: React.ReactNode;
  invitations: IncomingInvitation[];
  select: (invitation: IncomingInvitation) => void;
}) {
  return (
    <Table presentation="people">
      <TableHeader>
        <TableRow>
          <TableHead>{copy.organization}</TableHead>
          <TableHead>{copy.role}</TableHead>
          <TableHead>{copy.expires}</TableHead>
          <TableHead>
            <span className="sr-only">{copy.actions}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {invitations.map((invitation) => (
          <TableRow key={invitation.id}>
            <TableCell className="max-w-sm whitespace-normal break-words font-medium">
              {invitation.organization.name}
            </TableCell>
            <TableCell>{copy[invitation.role]}</TableCell>
            <TableCell className="text-xs text-muted-foreground tabular-nums">
              {new Date(invitation.expiresAt).toLocaleDateString()}
            </TableCell>
            <TableCell className="text-right">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => select(invitation)}
              >
                {copy.decline}
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
      {footer ? (
        <TableFooter>
          <TableRow>
            <TableCell colSpan={4}>{footer}</TableCell>
          </TableRow>
        </TableFooter>
      ) : null}
    </Table>
  );
}
