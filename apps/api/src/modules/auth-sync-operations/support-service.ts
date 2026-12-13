import { randomUUID } from 'node:crypto';

import type { DatabaseRuntime } from '@agentrail/db';

import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import {
  authSyncOperationLifecycle,
  type AuthSyncOperationLifecycle,
} from './operation-lifecycle.js';
import type { IdentityDirectory } from '../../ports/external-auth.js';
import {
  countEffectiveAdminsForSupport,
  findSupportExecutionAudit,
  findSupportOrganization,
  findSupportUser,
  listActiveAdminOrganizationIdsForUser,
} from './support-repository.js';
import { applyDisableUser, planDisableUser } from './disable-user-support.js';
import {
  applyResolveInvitation,
  planResolveInvitation,
} from './resolve-invitation-support.js';
import {
  applyReconcileDisabledIdentity,
  planReconcileDisabledIdentity,
} from './reconcile-disabled-identity-support.js';
import {
  applyReactivateOrganization,
  planReactivateOrganization,
} from './reactivate-organization-support.js';
import {
  applyDisableOrganization,
  planDisableOrganization,
} from './disable-organization-support.js';
import {
  applyDeleteOrganization,
  planDeleteOrganization,
} from './delete-organization-support.js';
import { applyDeleteUser, planDeleteUser } from './delete-user-support.js';
import {
  stopOrganizationRuns,
  type BrandVaultRunCanceller,
} from './stop-organization-runs.js';
import {
  EXECUTION_ID_REUSED_MESSAGE,
  SupportCommandError,
  hashPlan,
  supportAttribution,
} from './support-context.js';
import type { SupportCommand, SupportContext } from './support-context.js';

// `support-service.ts` stays the public entry point for this capability: the
// types and the command error live in `support-context.ts` so the command
// modules can share them, and are re-exported here so callers keep one import.
export * from './support-context.js';

/** The audit fact a refused command writes, and what it names. */
function rejectionOf(command: SupportCommand): {
  action: string;
  resourceType: 'user' | 'invitation' | 'organization';
} {
  switch (command.action) {
    case 'disable-user':
      return { action: 'support.disable_user_rejected', resourceType: 'user' };
    case 'resolve-invitation':
      return {
        action: 'support.invitation_resolution_rejected',
        resourceType: 'invitation',
      };
    case 'reconcile-disabled-identity':
      return {
        action: 'support.disabled_identity_reconcile_rejected',
        resourceType: 'user',
      };
    case 'reactivate-organization':
      return {
        action: 'support.organization_reactivation_rejected',
        resourceType: 'organization',
      };
    case 'disable-organization':
      return {
        action: 'support.organization_disable_rejected',
        resourceType: 'organization',
      };
    case 'delete-organization':
      return {
        action: 'support.organization_delete_rejected',
        resourceType: 'organization',
      };
    case 'delete-user':
      return {
        action: 'support.user_delete_rejected',
        resourceType: 'user',
      };
  }
}

import type { WakeReadiness } from '../agent-readiness/index.js';
export function createAuthTenancySupportService(input: {
  database: DatabaseRuntime['db'];
  wakeReadiness?: WakeReadiness;
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  readonly cancelBrandVaultRuns?: BrandVaultRunCanceller;
  externalAuth: IdentityDirectory;
  now?: () => Date;
  createOwnerToken?: () => string;
  operations?: AuthSyncOperationLifecycle;
  audits?: AuditWriter;
}) {
  const now = input.now ?? (() => new Date());
  const createOwnerToken = input.createOwnerToken ?? randomUUID;
  const operations = input.operations ?? authSyncOperationLifecycle;
  const audits = input.audits ?? auditWriter;

  async function affectedOrganizationIds(userId: string): Promise<string[]> {
    const organizations = await listActiveAdminOrganizationIdsForUser(
      input.database,
      userId,
    );
    const affected: string[] = [];
    for (const organization of organizations) {
      if (
        (await countEffectiveAdminsForSupport(
          input.database,
          organization.id,
        )) === 1
      ) {
        affected.push(organization.id);
      }
    }
    return affected;
  }

  async function auditRejected(inputAudit: {
    command: SupportCommand;
    operatorRef: string;
    executionId: string;
    planHash: string | null;
    idempotencyKey?: string | null;
  }): Promise<void> {
    const { action, resourceType } = rejectionOf(inputAudit.command);
    await input.database.transaction().execute((tx) =>
      audits.append(tx, {
        orgId: null,
        attribution: supportAttribution(inputAudit.operatorRef),
        action,
        resourceType,
        resourceId: inputAudit.command.resourceId,
        metadata: {
          executionId: inputAudit.executionId,
          ticketRef: inputAudit.command.ticketRef,
          reasonCode: inputAudit.command.reasonCode,
          planHash: inputAudit.planHash,
          ...(inputAudit.idempotencyKey
            ? {
                idempotencyKeyHash: hashPlan({
                  key: inputAudit.idempotencyKey,
                }),
              }
            : {}),
        },
        correlationId: null,
      }),
    );
  }

  async function assertExecutionKeyAvailable(inputExecution: {
    command: SupportCommand;
    operatorRef: string;
    executionId: string;
    idempotencyKey: string;
  }): Promise<void> {
    const existing = await findSupportExecutionAudit(input.database, {
      operatorRef: inputExecution.operatorRef,
      executionId: inputExecution.executionId,
    });
    if (!existing) return;
    const metadata =
      existing.metadata &&
      typeof existing.metadata === 'object' &&
      !Array.isArray(existing.metadata)
        ? existing.metadata
        : {};
    const sameResource =
      existing.resource_id === inputExecution.command.resourceId ||
      existing.correlation_id === inputExecution.command.resourceId;
    if (
      !sameResource ||
      metadata.idempotencyKeyHash !==
        hashPlan({ key: inputExecution.idempotencyKey })
    ) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        EXECUTION_ID_REUSED_MESSAGE,
      );
    }
  }

  async function hasResolvedTarget(command: SupportCommand): Promise<boolean> {
    if (command.action === 'resolve-invitation') {
      return Boolean(
        await operations.findById(input.database, command.resourceId),
      );
    }
    if (
      command.action === 'reactivate-organization' ||
      command.action === 'disable-organization' ||
      command.action === 'delete-organization'
    ) {
      return Boolean(
        await findSupportOrganization(input.database, command.resourceId),
      );
    }
    return Boolean(await findSupportUser(input.database, command.resourceId));
  }

  // The plumbing every support command shares, bound once.
  const deps: SupportContext = {
    database: input.database,
    externalAuth: input.externalAuth,
    ...(input.wakeReadiness ? { wakeReadiness: input.wakeReadiness } : {}),
    wakeRunner: input.wakeRunner,
    ...(input.cancelBrandVaultRuns
      ? { cancelBrandVaultRuns: input.cancelBrandVaultRuns }
      : {}),
    operations,
    audits,
    now,
    createOwnerToken,
    affectedOrganizationIds,
    auditRejected,
    assertExecutionKeyAvailable,
    hasResolvedTarget,
  };

  /** Whichever command this is: what it would do. */
  function plan(command: SupportCommand) {
    switch (command.action) {
      case 'disable-user':
        return planDisableUser(deps, command);
      case 'resolve-invitation':
        return planResolveInvitation(deps, command);
      case 'reconcile-disabled-identity':
        return planReconcileDisabledIdentity(deps, command);
      case 'reactivate-organization':
        return planReactivateOrganization(deps, command);
      case 'disable-organization':
        return planDisableOrganization(deps, command);
      case 'delete-organization':
        return planDeleteOrganization(deps, command);
      case 'delete-user':
        return planDeleteUser(deps, command);
    }
  }

  /** Whichever command this is: do it, as the plan with this hash said. */
  function apply(inputApply: {
    command: SupportCommand;
    operatorRef: string;
    executionId: string;
    planHash: string;
    idempotencyKey: string;
  }) {
    const { command, ...identity } = inputApply;
    switch (command.action) {
      case 'disable-user':
        return applyDisableUser(deps, { command, ...identity });
      case 'resolve-invitation':
        return applyResolveInvitation(deps, { command, ...identity });
      case 'reconcile-disabled-identity':
        return applyReconcileDisabledIdentity(deps, { command, ...identity });
      case 'reactivate-organization':
        return applyReactivateOrganization(deps, { command, ...identity });
      case 'disable-organization':
        return applyDisableOrganization(deps, { command, ...identity });
      case 'delete-organization':
        return applyDeleteOrganization(deps, { command, ...identity });
      case 'delete-user':
        return applyDeleteUser(deps, { command, ...identity });
    }
  }

  return {
    plan,
    apply,
    planDisableUser: (command: Parameters<typeof planDisableUser>[1]) =>
      planDisableUser(deps, command),
    applyDisableUser: (command: Parameters<typeof applyDisableUser>[1]) =>
      applyDisableUser(deps, command),
    planResolveInvitation: (
      command: Parameters<typeof planResolveInvitation>[1],
    ) => planResolveInvitation(deps, command),
    applyResolveInvitation: (
      command: Parameters<typeof applyResolveInvitation>[1],
    ) => applyResolveInvitation(deps, command),
    planReconcileDisabledIdentity: (
      command: Parameters<typeof planReconcileDisabledIdentity>[1],
    ) => planReconcileDisabledIdentity(deps, command),
    applyReconcileDisabledIdentity: (
      command: Parameters<typeof applyReconcileDisabledIdentity>[1],
    ) => applyReconcileDisabledIdentity(deps, command),
    planReactivateOrganization: (
      command: Parameters<typeof planReactivateOrganization>[1],
    ) => planReactivateOrganization(deps, command),
    applyReactivateOrganization: (
      command: Parameters<typeof applyReactivateOrganization>[1],
    ) => applyReactivateOrganization(deps, command),
    planDisableOrganization: (
      command: Parameters<typeof planDisableOrganization>[1],
    ) => planDisableOrganization(deps, command),
    applyDisableOrganization: (
      command: Parameters<typeof applyDisableOrganization>[1],
    ) => applyDisableOrganization(deps, command),
    planDeleteOrganization: (
      command: Parameters<typeof planDeleteOrganization>[1],
    ) => planDeleteOrganization(deps, command),
    applyDeleteOrganization: (
      command: Parameters<typeof applyDeleteOrganization>[1],
    ) => applyDeleteOrganization(deps, command),
    planDeleteUser: (command: Parameters<typeof planDeleteUser>[1]) =>
      planDeleteUser(deps, command),
    applyDeleteUser: (command: Parameters<typeof applyDeleteUser>[1]) =>
      applyDeleteUser(deps, command),
    stopOrganizationRuns: (
      stopInput: Parameters<typeof stopOrganizationRuns>[1],
    ) =>
      stopOrganizationRuns(
        {
          database: deps.database,
          audits: deps.audits,
          now: deps.now,
          ...(deps.cancelBrandVaultRuns
            ? { cancelBrandVaultRuns: deps.cancelBrandVaultRuns }
            : {}),
        },
        stopInput,
      ),
    auditRejected,
    assertExecutionKeyAvailable,
    hasResolvedTarget,
  };
}
