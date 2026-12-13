import type {
  AgentReadinessSettings,
  AgentReadinessSettingsRequest,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type AccessContextService,
  type OrganizationAccessContext,
  type OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import { ValidationError, recordNotFound } from '../../errors/index.js';
import { DEFAULT_INTERVAL_DAYS } from './scan-policy.js';
import { insertScan } from './scan-repository.js';
import {
  findSettings,
  findSettingUrls,
  findWebsiteUrl,
  replaceSettingUrls,
  upsertSettings,
} from './settings-repository.js';

import type { WakeReadiness } from './work-events.js';
const SETTINGS_SAVED = 'agent_readiness.settings_saved';
const WORKSPACE_RESOURCE = 'workspace';

export interface ReadinessSettingsService {
  read(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<AgentReadinessSettings>;
  /** Saving with readiness on starts a scan, unless one is already active. */
  save(
    context: OrganizationAdminContext,
    workspaceId: string,
    request: AgentReadinessSettingsRequest,
  ): Promise<AgentReadinessSettings>;
}

/**
 * The URLs as a scan would fetch them, refused when two are the same --
 * the website included, which every scan is given anyway.
 */
export function normalizeUrls(
  websiteUrl: string,
  urls: AgentReadinessSettingsRequest['urls'],
): AgentReadinessSettingsRequest['urls'] {
  const seen = new Set([new URL(websiteUrl).href]);
  return urls.map(({ kind, url }) => {
    const href = new URL(url).href;
    if (seen.has(href))
      throw new ValidationError(
        "A website is listed twice, or is the workspace's own website. Remove the repeat.",
      );
    seen.add(href);
    return { kind, url: href };
  });
}

export function createReadinessSettingsService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly wakeReadiness?: WakeReadiness;
  readonly accessContext?: AccessContextService;
  readonly audits?: AuditWriter;
  readonly now?: () => Date;
}): ReadinessSettingsService {
  const access = deps.accessContext ?? accessContextService;
  const audits = deps.audits ?? auditWriter;
  const now = deps.now ?? (() => new Date());

  async function current(
    executor: DatabaseExecutor,
    scope: { orgId: string; workspaceId: string },
  ): Promise<AgentReadinessSettings> {
    const [settings, urls, websiteUrl] = await Promise.all([
      findSettings(executor, scope),
      findSettingUrls(executor, scope),
      findWebsiteUrl(executor, scope),
    ]);
    return {
      enabled: settings?.enabled ?? true,
      intervalDays: settings?.interval_days ?? DEFAULT_INTERVAL_DAYS,
      websiteUrl,
      urls: urls.map((row) => ({ id: row.id, kind: row.kind, url: row.url })),
    };
  }

  return {
    async read(context, workspaceId) {
      const scope = await access.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      return current(deps.database, scope);
    },

    async save(context, workspaceId, request) {
      const savedAt = now();
      const scope = await deps.database.transaction().execute(async (tx) => {
        // Access is re-resolved inside the transaction: a membership revoked
        // after the route guard ran must not still carry write authority.
        const admin = access.requireAdmin(
          await access.requireOrganizationForMutation(
            tx,
            context.principal,
            context.orgId,
          ),
        );
        const workspace = await access.shareLiveWorkspace(tx, {
          orgId: admin.orgId,
          workspaceId,
        });
        if (!workspace) throw recordNotFound('workspace');
        const locked = { orgId: admin.orgId, workspaceId: workspace.id };
        const urls = normalizeUrls(
          await findWebsiteUrl(tx, locked),
          request.urls,
        );
        await upsertSettings(tx, {
          ...locked,
          enabled: request.enabled,
          intervalDays: request.intervalDays,
          updatedBy: admin.userId,
          now: savedAt,
        });
        await replaceSettingUrls(tx, { ...locked, urls, now: savedAt });
        await audits.append(tx, {
          orgId: admin.orgId,
          attribution: admin.attribution,
          action: SETTINGS_SAVED,
          resourceType: WORKSPACE_RESOURCE,
          resourceId: workspace.id,
          metadata: {
            enabled: request.enabled,
            intervalDays: request.intervalDays,
            docsUrls: urls.filter((url) => url.kind === 'docs').length,
            appUrls: urls.filter((url) => url.kind === 'app').length,
          },
          correlationId: null,
        });
        if (request.enabled)
          await insertScan(tx, {
            ...locked,
            trigger: 'settings_saved',
            requestedBy: admin.userId,
            now: savedAt,
          });
        return locked;
      });
      if (request.enabled) await deps.wakeReadiness?.();
      return current(deps.database, scope);
    },
  };
}
