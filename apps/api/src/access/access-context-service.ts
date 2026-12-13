import type {
  ConnectedAppInterface,
  OrganizationRole,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';

import {
  ApplicationError,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  recordNotFound,
} from '../errors/index.js';
import type {
  ApiKeyPrincipal,
  AuthenticatedPrincipal,
  AuthorizedPrincipal,
} from '../ports/external-auth-access-token.js';
import {
  findActiveIngestionTarget,
  findActiveOrganizationAccess,
  findActiveOrganizationAccessById,
  findActiveUserByExternalAuthId,
  findActiveWorkspaceInOrganization,
  shareLiveWorkspaceRow,
  findDefaultSwitchCandidateForUser,
  lockActiveMembershipForUser,
  lockActiveOrganizationByExternalAuthId,
  lockActiveOrganizationById,
  shareLiveApiKey,
  lockActiveUserByExternalAuthId,
  listActiveOrganizationsForUser,
} from './access-context-repository.js';

const UNCONNECTED_AGENT_REFUSED =
  'This agent is not connected to an account yet. Finish connecting it, then try again.';
const INACTIVE_ACCOUNT_REFUSED =
  'Your account is not active. Contact support for help.';

export interface RequestAttribution {
  readonly caller:
    | { readonly type: 'user'; readonly userId: string }
    | { readonly type: 'support'; readonly ref: string }
    | { readonly type: 'agent'; readonly ref: string }
    | {
        readonly type: 'app';
        readonly ref: string;
        readonly interface: ConnectedAppInterface;
      };
  readonly authorityUserId: string;
  readonly authenticationMode:
    'direct_user' | 'impersonated_user' | 'claimed_agent' | 'connected_app';
}

export interface IdentityContext {
  readonly principal: AuthorizedPrincipal;
  readonly userId: string;
  readonly attribution: RequestAttribution;
}

export interface OrganizationAccessContext extends IdentityContext {
  readonly orgId: string;
  readonly externalAuthOrgId: string;
  readonly membershipId: string;
  readonly role: OrganizationRole;
}

export interface WorkspaceAccessContext extends OrganizationAccessContext {
  readonly workspaceId: string;
}

/**
 * What a Customer API key's writes record: the key is the caller, and no
 * person stands behind it as authority.
 */
export interface ApiKeyAttribution {
  readonly caller: { readonly type: 'api_key'; readonly ref: string };
  readonly authorityUserId: null;
  readonly authenticationMode: 'api_key';
}

/**
 * A workspace API key's access to its one workspace. It is never a person's
 * context: it has no user, membership or role, so a service that takes only
 * `OrganizationAccessContext` can never be handed one. Services the Customer
 * API reuses take `WorkspaceReader` or `WorkspaceWriter` instead.
 */
export interface ApiKeyAccessContext {
  readonly principal: ApiKeyPrincipal;
  /** A key acts for no person, so what it creates names no creator. */
  readonly userId: null;
  readonly attribution: ApiKeyAttribution;
  readonly orgId: string;
  readonly workspaceId: string;
}

/** Who may read a workspace: a member of its organization, or its API key. */
export type WorkspaceReader = OrganizationAccessContext | ApiKeyAccessContext;

/**
 * Who may write through a service the Customer API reuses: an Admin, or an
 * API key whose route has already checked the permission it needs.
 */
export type WorkspaceWriter = OrganizationAdminContext | ApiKeyAccessContext;

/**
 * Whether a reader or writer is an API key rather than a person.
 * `userId` is `null` exclusively on `ApiKeyAccessContext` (and a string on
 * every person context), so reading it directly also avoids dereferencing
 * `principal` on partial test stubs that omit `principal`.
 */
export function isApiKeyContext(
  context: WorkspaceReader | WorkspaceWriter,
): context is ApiKeyAccessContext {
  return context.userId === null;
}

/** The context `requireApiKey` resolves for a key it found live. */
export function apiKeyAccessContext(
  principal: ApiKeyPrincipal,
): ApiKeyAccessContext {
  return {
    principal,
    userId: null,
    attribution: {
      caller: { type: 'api_key', ref: principal.caller.ref },
      authorityUserId: null,
      authenticationMode: 'api_key',
    },
    orgId: principal.orgId,
    workspaceId: principal.workspaceId,
  };
}

/** Every Customer API key secret starts with this; nothing else does. */
export const API_KEY_SECRET_PREFIX = 'ar_live_';

/** One answer for every refused key; it never says why. */
export const API_KEY_REFUSED =
  'This API key is not valid. Check the key, or create a new one in your workspace settings.';

/**
 * An organization context whose administrator role has been proven by
 * `requireAdmin`. Services that perform admin-only mutations take this type so
 * the proof travels with the value; no caller may assert or construct it.
 */
export type OrganizationAdminContext = OrganizationAccessContext & {
  readonly role: 'admin';
};

export class EmailNotVerifiedError extends ApplicationError {
  readonly code = 'EMAIL_NOT_VERIFIED';
  readonly statusCode = 403;

  constructor() {
    super('Verify your email address, then sign in again.');
  }
}

export class OrganizationContextInvalidError extends ApplicationError {
  readonly code = 'ORGANIZATION_CONTEXT_INVALID';
  readonly statusCode = 403;

  constructor() {
    super(
      'You no longer have access to this organization. Sign in again or choose another organization.',
    );
  }
}

/** An Admin turned agent access off for the organization. */
export class AgentAccessDisabledError extends ApplicationError {
  readonly code = 'AGENT_ACCESS_DISABLED';
  readonly statusCode = 403;

  constructor() {
    super(
      'An Admin turned off agent access for this organization. Ask an Admin to turn it back on.',
    );
  }
}

/**
 * Connected apps and claimed agents act for a person; when agent access is
 * off they are refused wherever they resolve the organization. People are
 * never affected.
 */
function refuseAgentsWhenOff(
  principal: AuthenticatedPrincipal,
  agentAccessEnabled: boolean,
): void {
  if (
    !agentAccessEnabled &&
    (principal.mode === 'connected_app' || principal.mode === 'claimed_agent')
  ) {
    throw new AgentAccessDisabledError();
  }
}

export class AdminRequiredError extends ApplicationError {
  readonly code = 'ADMIN_REQUIRED';
  readonly statusCode = 403;

  constructor() {
    super(
      'Only an Admin can do this. Ask an Admin of this organization for help.',
    );
  }
}

function requestAttribution(
  principal: AuthorizedPrincipal,
  userId: string,
): RequestAttribution {
  return principal.mode === 'direct_user'
    ? {
        caller: { type: 'user', userId },
        authorityUserId: userId,
        authenticationMode: principal.mode,
      }
    : {
        caller: principal.caller,
        authorityUserId: userId,
        authenticationMode: principal.mode,
      };
}

async function requireIdentity(
  executor: DatabaseExecutor,
  principal: AuthenticatedPrincipal,
): Promise<IdentityContext> {
  if (principal.mode === 'unclaimed_agent') {
    throw new AuthorizationError(UNCONNECTED_AGENT_REFUSED);
  }
  const user = await findActiveUserByExternalAuthId(
    executor,
    principal.authority.externalAuthUserId,
  );
  if (!user) {
    throw new AuthorizationError(INACTIVE_ACCOUNT_REFUSED);
  }
  if (user.credentialUserId !== null && user.emailVerifiedAt === null) {
    throw new EmailNotVerifiedError();
  }
  return {
    principal,
    userId: user.userId,
    attribution: requestAttribution(principal, user.userId),
  };
}

async function requireOrganization(
  executor: DatabaseExecutor,
  principal: AuthenticatedPrincipal,
  routeOrgId?: string,
): Promise<OrganizationAccessContext> {
  const identity = await requireIdentity(executor, principal);
  if (!principal.externalAuthOrgId) {
    throw new OrganizationContextInvalidError();
  }
  const access = await findActiveOrganizationAccess(
    executor,
    identity.userId,
    principal.externalAuthOrgId,
  );
  if (!access) {
    throw new OrganizationContextInvalidError();
  }
  if (routeOrgId !== undefined && routeOrgId !== access.orgId) {
    throw recordNotFound('organization');
  }
  if (access.externalAuthOrgId === null) {
    throw new OrganizationContextInvalidError();
  }
  refuseAgentsWhenOff(principal, access.agentAccessEnabled);
  return {
    ...identity,
    orgId: access.orgId,
    externalAuthOrgId: access.externalAuthOrgId,
    membershipId: access.membershipId,
    role: access.role,
  };
}

/**
 * A Customer API key's write: its row is still live, its organization still
 * active (and locked, as a person's write locks it) and its workspace still
 * there. Which writes the key may make is its route's permission check.
 */
async function requireApiKeyForMutation(
  executor: DatabaseExecutor,
  principal: ApiKeyPrincipal,
  routeOrgId: string,
): Promise<ApiKeyAccessContext> {
  if (routeOrgId !== principal.orgId) throw recordNotFound('organization');
  const organization = await lockActiveOrganizationById(
    executor,
    principal.orgId,
  );
  if (!organization) throw new AuthenticationError(API_KEY_REFUSED);
  const key = await shareLiveApiKey(executor, {
    orgId: principal.orgId,
    workspaceId: principal.workspaceId,
    apiKeyId: principal.caller.ref,
  });
  if (!key) throw new AuthenticationError(API_KEY_REFUSED);
  const workspace = await shareLiveWorkspaceRow(executor, {
    orgId: principal.orgId,
    workspaceId: principal.workspaceId,
  });
  if (!workspace) throw new AuthenticationError(API_KEY_REFUSED);
  return apiKeyAccessContext(principal);
}

function requireOrganizationForMutation(
  executor: DatabaseExecutor,
  principal: ApiKeyPrincipal,
  routeOrgId: string,
): Promise<ApiKeyAccessContext>;
function requireOrganizationForMutation(
  executor: DatabaseExecutor,
  principal: AuthenticatedPrincipal,
  routeOrgId: string,
): Promise<OrganizationAccessContext>;
function requireOrganizationForMutation(
  executor: DatabaseExecutor,
  principal: AuthenticatedPrincipal | ApiKeyPrincipal,
  routeOrgId: string,
): Promise<OrganizationAccessContext | ApiKeyAccessContext>;
async function requireOrganizationForMutation(
  executor: DatabaseExecutor,
  principal: AuthenticatedPrincipal | ApiKeyPrincipal,
  routeOrgId: string,
): Promise<OrganizationAccessContext | ApiKeyAccessContext> {
  if (principal.mode === 'api_key') {
    return requireApiKeyForMutation(executor, principal, routeOrgId);
  }
  if (principal.mode === 'unclaimed_agent') {
    throw new AuthorizationError(UNCONNECTED_AGENT_REFUSED);
  }
  if (!principal.externalAuthOrgId) {
    throw new OrganizationContextInvalidError();
  }
  const user = await lockActiveUserByExternalAuthId(
    executor,
    principal.authority.externalAuthUserId,
  );
  if (!user) {
    throw new AuthorizationError(INACTIVE_ACCOUNT_REFUSED);
  }
  if (user.credentialUserId !== null && user.emailVerifiedAt === null) {
    throw new EmailNotVerifiedError();
  }
  const organization = await lockActiveOrganizationByExternalAuthId(
    executor,
    principal.externalAuthOrgId,
  );
  if (!organization || organization.orgId !== routeOrgId) {
    throw recordNotFound('organization');
  }
  // Under the organization's row lock, so a switch turned off while this
  // request ran still stops the write.
  refuseAgentsWhenOff(principal, organization.agentAccessEnabled);
  const membership = await lockActiveMembershipForUser(executor, {
    orgId: organization.orgId,
    userId: user.userId,
  });
  if (!membership) {
    throw new OrganizationContextInvalidError();
  }
  if (organization.externalAuthOrgId === null) {
    throw new OrganizationContextInvalidError();
  }
  return {
    principal,
    userId: user.userId,
    attribution: requestAttribution(principal, user.userId),
    orgId: organization.orgId,
    externalAuthOrgId: organization.externalAuthOrgId,
    membershipId: membership.membershipId,
    role: membership.role,
  };
}

function requireAdmin(
  context: OrganizationAccessContext,
): OrganizationAdminContext {
  if (context.role !== 'admin') {
    throw new AdminRequiredError();
  }
  return { ...context, role: 'admin' };
}

/**
 * A person must be an Admin to write; an API key reaches the write only
 * through a route that checked its permission, so it passes as it is.
 */
function requireWriter(context: ApiKeyAccessContext): ApiKeyAccessContext;
function requireWriter(
  context: OrganizationAccessContext,
): OrganizationAdminContext;
function requireWriter(
  context: OrganizationAccessContext | ApiKeyAccessContext,
): WorkspaceWriter;
function requireWriter(
  context: OrganizationAccessContext | ApiKeyAccessContext,
): WorkspaceWriter {
  return isApiKeyContext(context) ? context : requireAdmin(context);
}

function requireWorkspace(
  executor: DatabaseExecutor,
  context: ApiKeyAccessContext,
  workspaceId: string,
): Promise<ApiKeyAccessContext>;
function requireWorkspace(
  executor: DatabaseExecutor,
  context: OrganizationAccessContext,
  workspaceId: string,
): Promise<WorkspaceAccessContext>;
function requireWorkspace(
  executor: DatabaseExecutor,
  context: WorkspaceReader,
  workspaceId: string,
): Promise<WorkspaceAccessContext | ApiKeyAccessContext>;
async function requireWorkspace(
  executor: DatabaseExecutor,
  context: WorkspaceReader,
  workspaceId: string,
): Promise<WorkspaceAccessContext | ApiKeyAccessContext> {
  // A key reaches its own workspace and no other.
  if (isApiKeyContext(context) && workspaceId !== context.workspaceId) {
    throw recordNotFound('workspace');
  }
  const workspace = await findActiveWorkspaceInOrganization(
    executor,
    context.orgId,
    workspaceId,
  );
  if (!workspace) {
    throw recordNotFound('workspace');
  }
  return { ...context, workspaceId: workspace.workspaceId };
}

/**
 * The live workspace a write lands in, shared for its transaction; for an
 * API key, only the key's own workspace.
 */
async function shareWorkspaceFor(
  executor: DatabaseExecutor,
  context: WorkspaceReader | WorkspaceWriter,
  workspaceId: string,
) {
  if (isApiKeyContext(context) && workspaceId !== context.workspaceId) {
    return undefined;
  }
  return shareLiveWorkspaceRow(executor, {
    orgId: context.orgId,
    workspaceId,
  });
}

async function resolveIngestionTarget(
  executor: DatabaseExecutor,
  ingestionKey: string,
) {
  const target = await findActiveIngestionTarget(executor, ingestionKey);
  if (!target) {
    throw new NotFoundError(
      'This key is not valid. Check the key and try again.',
    );
  }
  return target;
}

/**
 * A person, by their WorkOS id, in an organization they picked by its own id:
 * an active member of an active organization with agent access on. For
 * approving a connected app there and for the CLI's organization switch,
 * where the organization is not the one a session holds.
 */
async function requireOrganizationForConnectedApp(
  executor: DatabaseExecutor,
  input: { externalAuthUserId: string; orgId: string },
): Promise<{ orgId: string; externalAuthOrgId: string }> {
  const user = await findActiveUserByExternalAuthId(
    executor,
    input.externalAuthUserId,
  );
  if (!user) throw new OrganizationContextInvalidError();
  const access = await findActiveOrganizationAccessById(
    executor,
    user.userId,
    input.orgId,
  );
  if (!access || access.externalAuthOrgId === null) {
    throw new OrganizationContextInvalidError();
  }
  if (!access.agentAccessEnabled) throw new AgentAccessDisabledError();
  return { orgId: access.orgId, externalAuthOrgId: access.externalAuthOrgId };
}

export const accessContextService = {
  requireIdentity,
  requireOrganization,
  requireOrganizationForMutation,
  requireOrganizationForConnectedApp,
  requireAdmin,
  requireWriter,
  requireWorkspace,
  shareLiveWorkspace: shareLiveWorkspaceRow,
  shareWorkspaceFor,
  listCurrentUserOrganizations: listActiveOrganizationsForUser,
  findDefaultSwitchCandidate: findDefaultSwitchCandidateForUser,
  resolveIngestionTarget,
} as const;

export type AccessContextService = typeof accessContextService;
