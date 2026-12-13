import {
  organizationBootstrapResponseSchema,
  organizationResponseSchema,
  leaveOrganizationResponseSchema,
  type OrganizationCreateRequest,
  type OrganizationRenameRequest,
} from '@agentrail/contracts';
import type { CommandExecutor } from '../commands/use-command';
export const createOrganization = (
  execute: CommandExecutor,
  values: OrganizationCreateRequest,
) =>
  execute('/v1/organizations', organizationBootstrapResponseSchema, {
    method: 'POST',
    body: values,
  });
export const renameOrganization = (
  execute: CommandExecutor,
  orgId: string,
  values: OrganizationRenameRequest,
) =>
  execute(`/v1/organizations/${orgId}`, organizationResponseSchema, {
    method: 'PATCH',
    body: values,
  });
export const leaveOrganization = (execute: CommandExecutor, orgId: string) =>
  execute(`/v1/organizations/${orgId}/leave`, leaveOrganizationResponseSchema, {
    method: 'POST',
  });
