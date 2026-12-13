'use client';
import { useRef, useState } from 'react';
import { type OrganizationCreateRequest } from '@agentrail/contracts';
import { useCreateOrganizationMutation } from '../../api/organizations/mutations';
import { useOrganizationTransition } from '../../lib/auth/use-organization-transition';
import { blockSession } from '../../lib/auth/session-events';
import { routes } from '../../lib/routes';
import { afterOrganizationCreated } from './destination';
/** `pending.connect`: an app's approval waits for this person to come back. */
export function useCreateOrganization(pending: { connect: boolean }) {
  const afterCreate = afterOrganizationCreated(pending);
  const command = useCreateOrganizationMutation();
  const submitting = useRef(false);
  const submittedValues = useRef<OrganizationCreateRequest | undefined>(
    undefined,
  );
  const transition = useOrganizationTransition();
  const [createdOrganizationId, setCreatedOrganizationId] = useState<string>();
  async function submit(values: OrganizationCreateRequest) {
    if (submitting.current) return;
    submitting.current = true;
    // Next creates the organization and opens the tools screen, or goes back
    // to an app's approval. Research starts later, when Finish Setup is
    // pressed.
    if (createdOrganizationId) {
      await transition.switchTo(createdOrganizationId, afterCreate);
      return;
    }
    const recovering = Boolean(command.operation) || command.uncertain;
    if (!recovering) submittedValues.current = values;
    const result = await command.submit(submittedValues.current ?? values);
    if (result?.data) {
      setCreatedOrganizationId(result.data.organization.id);
      await transition.switchTo(result.data.organization.id, afterCreate);
    } else if (result) {
      blockSession();
      window.location.replace(routes.home);
    } else submitting.current = false;
  }
  return {
    command,
    transition,
    createdOrganizationId,
    pending: command.busy || transition.pending,
    submit,
  };
}
