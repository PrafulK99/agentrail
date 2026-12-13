import { createHash, createHmac, randomBytes } from 'node:crypto';

import type {
  JourneyHashKeyReplaced,
  JourneySource,
  JourneySourceCreated,
  JourneySourceCreateRequest,
  JourneySourceListResponse,
  JourneySourceParams,
  JourneySourceListQuery,
} from '@agentrail/contracts';
import type {
  DatabaseRuntime,
  JourneySourceKind,
  JourneySurface,
} from '@agentrail/db';

import type {
  AccessContextService,
  OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { accessContextService } from '../../access/access-context-service.js';
import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { recordNotFound } from '../../errors/index.js';
import {
  findWorkspaceHashKey,
  insertSource,
  listLiveSourcesPage,
  replaceWorkspaceHashKey,
  revokeSource,
  setSourcePayloadCapture,
} from './repository.js';

const SOURCE_RESOURCE = 'journey_source';
const SOURCE_CREATED = 'journey_source.created';
const SOURCE_REVOKED = 'journey_source.revoked';
const PAYLOAD_CAPTURE_SET = 'journey_source.payload_capture_set';
const WORKSPACE_RESOURCE = 'workspace';
const HASH_KEY_REPLACED = 'journey_hash_key.replaced';
const SECRET_PREFIX = 'ajs_';
/** A browser source's key goes into its pages: a prefix of its own says it is public. */
const PUBLIC_KEY_PREFIX = 'ajp_';
const CURSOR_NAMESPACE = 'journey_sources';

/** A new source's secret: 256 random bits behind the prefix that names it. */
export function mintSourceSecret(kind: JourneySourceKind): string {
  const prefix = kind === 'browser' ? PUBLIC_KEY_PREFIX : SECRET_PREFIX;
  return `${prefix}${randomBytes(32).toString('base64url')}`;
}

/**
 * The SHA-256 a source's secret is stored and found by. A secret is 256
 * random bits, which no one guesses, so a plain hash keeps it as safe as a
 * slow one would, and a call finds its source with one index read.
 */
export function secretSha256(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/**
 * The public id of a workspace's hash key (`hashKeyIdOf` of `agentrail-core`):
 * the first 16 hex characters of its SHA-256.
 */
export function hashKeyIdOf(hashKey: string): string {
  return createHash('sha256')
    .update(hashKey, 'utf8')
    .digest('hex')
    .slice(0, 16);
}

/**
 * A client address as a component would hash it, and the id of the key:
 * `keyedHash` and `hashKeyIdOf` of `agentrail-core`, which a test holds equal.
 * Not those functions: they keep every key they are given for the life of the
 * process, as suits a component's one key, and a collector meets every
 * workspace's, whose replaced key must be forgotten.
 */
export function hashedAddress(
  hashKey: string,
  address: string,
): { readonly egress: string; readonly hashKeyId: string } {
  return {
    egress: createHmac('sha256', hashKey)
      .update(address, 'utf8')
      .digest('hex')
      .slice(0, 32),
    hashKeyId: hashKeyIdOf(hashKey),
  };
}

/**
 * How a source's secret is kept: only its hash and its last characters, so
 * no one who reads the database can send as the source. A browser source's
 * key is public, in every page of the site, and its listing shows it whole.
 */
export function storedSecret(kind: JourneySourceKind, secret: string) {
  return {
    secretSha256: secretSha256(secret),
    secretHint: secret.slice(-4),
    publicKey: kind === 'browser' ? secret : null,
  };
}

export interface JourneySourceService {
  list(
    context: OrganizationAdminContext,
    workspaceId: string,
    query: JourneySourceListQuery,
  ): Promise<JourneySourceListResponse>;
  /** A new source, the one time its secret is shown. */
  create(
    context: OrganizationAdminContext,
    workspaceId: string,
    request: JourneySourceCreateRequest,
  ): Promise<JourneySourceCreated>;
  revoke(
    context: OrganizationAdminContext,
    params: JourneySourceParams,
  ): Promise<{ revokedSourceId: string }>;
  /**
   * Turns keeping a live source's payloads on or off. Off stops new
   * captures; what was kept stays until it expires.
   */
  setPayloadCapture(
    context: OrganizationAdminContext,
    params: JourneySourceParams,
    payloadCapture: boolean,
  ): Promise<JourneySource>;
  /**
   * A new hash key for the workspace, in place of the old one, which is
   * forgotten: what it hashed is compared only with what it hashed.
   */
  replaceHashKey(
    context: OrganizationAdminContext,
    workspaceId: string,
  ): Promise<JourneyHashKeyReplaced>;
}

function source(row: {
  readonly id: string;
  readonly kind: JourneySourceKind;
  readonly label: string;
  readonly secret_hint: string;
  readonly public_key: string | null;
  readonly surfaces: JourneySurface[];
  readonly created_at: Date;
  readonly last_seen_at: Date | null;
  readonly payload_capture: boolean;
}): JourneySource {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    // A secret's last characters, which is all a listing ever shows.
    hint: `…${row.secret_hint}`,
    surfaces: row.surfaces,
    createdAt: row.created_at.toISOString(),
    lastSeenAt: row.last_seen_at?.toISOString() ?? null,
    // A page carries it: it is no secret.
    publicKey: row.public_key,
    payloadCapture: row.payload_capture,
  };
}

export function createJourneySourceService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly accessContext?: AccessContextService;
  readonly audits?: AuditWriter;
  readonly now?: () => Date;
}): JourneySourceService {
  const {
    database,
    accessContext = accessContextService,
    audits = auditWriter,
    now = () => new Date(),
  } = deps;

  async function lockedScope(
    tx: DatabaseRuntime['db'],
    context: OrganizationAdminContext,
    workspaceId: string,
  ) {
    const freshOrganization =
      await accessContext.requireOrganizationForMutation(
        tx,
        context.principal,
        context.orgId,
      );
    const admin = accessContext.requireAdmin(freshOrganization);
    const workspace = await accessContext.shareLiveWorkspace(tx, {
      orgId: admin.orgId,
      workspaceId,
    });
    if (!workspace) throw recordNotFound('workspace');
    return { admin, orgId: admin.orgId, workspaceId: workspace.id };
  }

  return {
    async list(context, workspaceId, query) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const cursor = decodeTimestampIdCursor(CURSOR_NAMESPACE, query.cursor);
      const rows = await listLiveSourcesPage(database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
        filters: query,
      });
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(source),
        nextCursor:
          hasMore && last
            ? encodeTimestampIdCursor(CURSOR_NAMESPACE, {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async create(context, workspaceId, request) {
      const createdAt = now();
      const secret = mintSourceSecret(request.kind);
      return database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, workspaceId);
        const row = await insertSource(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          kind: request.kind,
          label: request.label,
          ...storedSecret(request.kind, secret),
          createdBy: scope.admin.userId,
          now: createdAt,
        });
        // A page hashes nothing, and the key must never go into one.
        const hashKey =
          request.kind === 'browser'
            ? null
            : await findWorkspaceHashKey(tx, scope);
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: SOURCE_CREATED,
          resourceType: SOURCE_RESOURCE,
          resourceId: row.id,
          metadata: { workspaceId: scope.workspaceId, kind: row.kind },
          correlationId: null,
        });
        // The one time it is shown: only its hash is kept.
        return { ...source(row), secret, hashKey };
      });
    },

    async revoke(context, params) {
      const revokedAt = now();
      return database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const revoked = await revokeSource(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          sourceId: params.sourceId,
          revokedBy: scope.admin.userId,
          now: revokedAt,
        });
        if (!revoked) throw recordNotFound('journey source');
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: SOURCE_REVOKED,
          resourceType: SOURCE_RESOURCE,
          resourceId: revoked.id,
          metadata: { workspaceId: scope.workspaceId, kind: revoked.kind },
          correlationId: null,
        });
        return { revokedSourceId: revoked.id };
      });
    },

    async setPayloadCapture(context, params, payloadCapture) {
      return database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const row = await setSourcePayloadCapture(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          sourceId: params.sourceId,
          payloadCapture,
        });
        if (!row) throw recordNotFound('journey source');
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: PAYLOAD_CAPTURE_SET,
          resourceType: SOURCE_RESOURCE,
          resourceId: row.id,
          metadata: {
            workspaceId: scope.workspaceId,
            kind: row.kind,
            payloadCapture,
          },
          correlationId: null,
        });
        return source(row);
      });
    },

    async replaceHashKey(context, workspaceId) {
      return database.transaction().execute(async (tx) => {
        // The workspace's lock, as a source's creation takes it: one created
        // meanwhile is shown the old key before, or the new one after.
        const scope = await lockedScope(tx, context, workspaceId);
        const hashKey = await replaceWorkspaceHashKey(tx, scope);
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: HASH_KEY_REPLACED,
          resourceType: WORKSPACE_RESOURCE,
          resourceId: scope.workspaceId,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return { hashKey };
      });
    },
  };
}
