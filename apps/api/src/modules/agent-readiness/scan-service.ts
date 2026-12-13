import type { AgentReadinessScanView } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type AccessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { InvariantViolationError } from '../../errors/index.js';
import { isSilent, SILENT_SCAN_CAUSE } from './scan-policy.js';
import {
  endSilentScan,
  insertScan,
  lockActiveScan,
} from './scan-repository.js';
import { scanView } from './scan-view.js';
import { findSettings } from './settings-repository.js';

import type { WakeReadiness } from './work-events.js';

export type ScanNowOutcome =
  | { readonly kind: 'started'; readonly scan: AgentReadinessScanView }
  /** The workspace already has a scan waiting, running or being scored. */
  | { readonly kind: 'active'; readonly scan: AgentReadinessScanView }
  /** Readiness is off: no scan starts, by schedule or by hand. */
  | { readonly kind: 'off' };

export interface ReadinessScanService {
  scanNow(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<ScanNowOutcome>;
}

export function createReadinessScanService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly wakeReadiness?: WakeReadiness;
  readonly accessContext?: AccessContextService;
  readonly now?: () => Date;
}): ReadinessScanService {
  const access = deps.accessContext ?? accessContextService;
  const now = deps.now ?? (() => new Date());

  return {
    async scanNow(context, workspaceId) {
      const scope = await access.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const at = now();
      const decided = await deps.database.transaction().execute(async (tx) => {
        const settings = await findSettings(tx, scope);
        if (settings && !settings.enabled) return { kind: 'off' as const };
        const active = await lockActiveScan(tx, scope);
        if (active) {
          // A scan whose worker went silent past its budget and the buffer
          // is ended here, on contact, rather than waiting for the hourly
          // job; a report arriving after this is refused as lost.
          const silent =
            active.state === 'running' &&
            active.claimed_at !== null &&
            active.budget_seconds !== null &&
            isSilent(
              {
                claimedAt: active.claimed_at,
                budgetSeconds: active.budget_seconds,
              },
              at,
            );
          if (!silent) return { kind: 'active' as const, scanId: active.id };
          await endSilentScan(tx, {
            ...scope,
            scanId: active.id,
            cause: SILENT_SCAN_CAUSE,
            now: at,
          });
        }
        const started = await insertScan(tx, {
          ...scope,
          trigger: 'scan_now',
          requestedBy: scope.userId,
          now: at,
        });
        if (started) return { kind: 'started' as const, scanId: started.id };
        // Another request started one between the read and the insert.
        const raced = await lockActiveScan(tx, scope);
        if (!raced)
          throw new InvariantViolationError(
            'a scan conflicted with an active scan that is not there',
          );
        return { kind: 'active' as const, scanId: raced.id };
      });
      if (decided.kind === 'off') return decided;
      if (decided.kind === 'started') await deps.wakeReadiness?.();
      const scan = await scanView(deps.database, {
        ...scope,
        scanId: decided.scanId,
      });
      if (!scan)
        throw new InvariantViolationError(
          `scan ${decided.scanId} vanished after it was read`,
        );
      return { kind: decided.kind, scan };
    },
  };
}
