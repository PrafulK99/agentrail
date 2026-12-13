import type {
  SimulationSettingsResponse,
  SimulationSettingsUpdateRequest,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type AccessContextService,
  type OrganizationAccessContext,
  type OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import { recordNotFound } from '../../errors/index.js';
import { DEFAULT_CADENCE, DEFAULT_SAMPLES } from './prompt-schedule-policy.js';
import { countScheduledPairs } from './prompt-schedule-repository.js';
import {
  findSimulationSettings,
  upsertSimulationSettings,
} from './settings-repository.js';

const SIMULATION_SETTINGS_UPDATED = 'simulation_settings.updated';
const SIMULATION_SETTINGS_RESOURCE = 'simulation_settings';

/**
 * How a workspace's prompts run on the schedule: how often, and how many runs
 * each prompt gets on each of its agent/models. Any member reads them; an
 * Admin changes them, because more samples spend more on the workspace's
 * behalf. A workspace nobody has set up reads as the defaults, and its row is
 * written on the first save.
 */
export interface SimulationSettingsService {
  get(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<SimulationSettingsResponse>;
  update(
    context: OrganizationAdminContext,
    workspaceId: string,
    request: SimulationSettingsUpdateRequest,
  ): Promise<SimulationSettingsResponse>;
  /**
   * How many scenarios the schedule runs on each agent model, whatever has
   * run this period: what the samples multiply each period.
   */
  scheduledPairs(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<ScheduledAgentModel[]>;
}

export interface ScheduledAgentModel {
  readonly agentModelId: string;
  readonly agent: string;
  readonly model: string;
  readonly scenarios: number;
}

const DEFAULTS: SimulationSettingsResponse = {
  samples: DEFAULT_SAMPLES,
  cadence: DEFAULT_CADENCE,
};

export function createSimulationSettingsService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly access?: AccessContextService;
  readonly audit?: AuditWriter;
  readonly now?: () => Date;
}): SimulationSettingsService {
  const access = deps.access ?? accessContextService;
  const audit = deps.audit ?? auditWriter;
  const now = deps.now ?? (() => new Date());

  return {
    async get(context, workspaceId) {
      const workspace = await access.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const saved = await findSimulationSettings(deps.database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
      });
      return saved ?? DEFAULTS;
    },

    async scheduledPairs(context, workspaceId) {
      const workspace = await access.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const rows = await countScheduledPairs(deps.database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
      });
      return rows.map((row) => ({
        agentModelId: row.agent_model_id,
        agent: row.agent,
        model: row.model,
        scenarios: row.scenarios,
      }));
    },

    update(context, workspaceId, request) {
      const changedAt = now();
      return deps.database.transaction().execute(async (tx) => {
        // Re-resolved inside the transaction: a membership revoked after the
        // route guard ran must not still carry the authority to spend.
        const freshOrganization = await access.requireOrganizationForMutation(
          tx,
          context.principal,
          context.orgId,
        );
        const freshAdmin = access.requireAdmin(freshOrganization);
        const workspace = await access.shareLiveWorkspace(tx, {
          orgId: freshAdmin.orgId,
          workspaceId,
        });
        if (!workspace) {
          throw recordNotFound('workspace');
        }
        const where = { orgId: freshAdmin.orgId, workspaceId: workspace.id };
        const current = (await findSimulationSettings(tx, where)) ?? DEFAULTS;
        const saved = await upsertSimulationSettings(tx, {
          ...where,
          samples: request.samples ?? current.samples,
          cadence: request.cadence ?? current.cadence,
          now: changedAt,
        });
        await audit.append(tx, {
          orgId: freshAdmin.orgId,
          attribution: freshAdmin.attribution,
          action: SIMULATION_SETTINGS_UPDATED,
          resourceType: SIMULATION_SETTINGS_RESOURCE,
          resourceId: workspace.id,
          metadata: {
            workspaceId: workspace.id,
            samples: saved.samples,
            cadence: saved.cadence,
          },
          correlationId: null,
        });
        return saved;
      });
    },
  };
}
