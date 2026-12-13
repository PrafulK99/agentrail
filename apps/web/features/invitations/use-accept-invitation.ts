'use client';
import { useRef, useState } from 'react';
import { useAcceptInvitationMutation } from '../../api/invitations/mutations';
import { useOrganizationTransition } from '../../lib/auth/use-organization-transition';
import { blockSession } from '../../lib/auth/session-events';
import { routes } from '../../lib/routes';

export function useAcceptInvitation(token: string) {
  const command = useAcceptInvitationMutation();
  const transition = useOrganizationTransition();
  const submitting = useRef(false);
  const [opening, setOpening] = useState(false);
  async function accept() {
    if (submitting.current) return;
    submitting.current = true;
    const result = await command.submit(token);
    if (!result) {
      submitting.current = false;
      return;
    }
    setOpening(true);
    if (result.data) {
      await transition.switchTo(
        result.data.context.organization.id,
        routes.completeInvitation,
      );
    } else {
      blockSession();
      window.location.replace(routes.resolveAcceptedInvitation);
    }
  }
  return {
    command,
    pending: command.busy || opening || transition.pending,
    accept,
  };
}
