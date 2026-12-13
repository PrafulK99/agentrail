'use client';
import { useState, useTransition } from 'react';
import type { OrganizationMemberSummary } from '@agentrail/contracts';
import { ApiError } from '../../api/errors';
import { useLeaveEligibilityMembers } from '../../api/members/leave-eligibility';
import { useLeaveOrganizationMutation } from '../../api/organizations/mutations';
import { useOrganization } from '../../lib/organization-context';
import { blockSession } from '../../lib/auth/session-events';
import { routes } from '../../lib/routes';

function activeAdminIds(members: OrganizationMemberSummary[]) {
  return [
    ...new Set(
      members
        .filter(
          (member) => member.role === 'admin' && member.status === 'active',
        )
        .map((member) => member.id),
    ),
  ].sort();
}

function lastAdminRejection(error: unknown) {
  return error instanceof ApiError && error.code === 'LAST_ADMIN_REQUIRED'
    ? error
    : null;
}

export function useLeaveEligibility() {
  const { role } = useOrganization();
  const roster = useLeaveEligibilityMembers();
  const admin = role === 'admin';
  const checking =
    admin &&
    roster.fetchStatus !== 'paused' &&
    (roster.isPending || roster.isFetching);
  const unavailable =
    admin &&
    (roster.fetchStatus === 'paused' || (!checking && !roster.isSuccess));
  const complete = admin && roster.isSuccess && roster.fetchStatus === 'idle';
  const admins = complete ? activeAdminIds(roster.data) : [];
  const restricted = complete && admins.length <= 1;
  return {
    roster,
    checking,
    unavailable,
    restricted,
    blocked: checking || unavailable || restricted,
    fingerprint: complete ? admins.join(',') : null,
  };
}

export function useLeaveOrganization() {
  const { organization } = useOrganization();
  const eligibility = useLeaveEligibility();
  const command = useLeaveOrganizationMutation(organization.id);
  const [submittedFingerprint, setSubmittedFingerprint] = useState<
    string | null
  >(null);
  const [completing, startCompletion] = useTransition();
  const [rejection, setRejection] = useState<{
    error: ApiError;
    fingerprint: string | null;
  } | null>(null);
  const lastAdminError = lastAdminRejection(command.error);
  if (lastAdminError && rejection?.error !== lastAdminError) {
    setRejection({
      error: lastAdminError,
      fingerprint: submittedFingerprint,
    });
  }
  const changedAdmins = hasChangedEligibleAdmins(
    rejection?.fingerprint,
    eligibility,
  );
  const restricted =
    eligibility.restricted ||
    Boolean(
      (lastAdminError && rejection?.error !== lastAdminError) ||
      (rejection && !changedAdmins),
    );
  const pending = command.busy || completing;
  const recovering = Boolean(command.operation) || command.uncertain;
  const blocked =
    !pending && !recovering && (eligibility.blocked || restricted);
  async function leave() {
    if (blocked || pending) return;
    if (!recovering) setSubmittedFingerprint(eligibility.fingerprint);
    const result = await command.submit();
    if (result) {
      blockSession();
      window.location.replace(routes.home);
    }
  }
  return {
    command,
    pending,
    blocked,
    restricted,
    lastAdminError,
    checking: eligibility.checking,
    unavailable: eligibility.unavailable,
    refreshing: eligibility.roster.isFetching,
    refresh: () => void eligibility.roster.refetch(),
    leave: () => startCompletion(leave),
  };
}

function hasChangedEligibleAdmins(
  previous: string | null | undefined,
  eligibility: ReturnType<typeof useLeaveEligibility>,
) {
  return Boolean(
    previous &&
    eligibility.fingerprint &&
    previous !== eligibility.fingerprint &&
    !eligibility.blocked,
  );
}
