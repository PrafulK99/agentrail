import type {
  SimulationClaimRequest,
  SimulationClaimResponse,
} from '@agentrail/contracts';

import type { ConnectorInspectionRunnerService } from '../connector-inspections/index.js';
import type { SimulationExecutionService } from './execution-service.js';
import type { SimulationPreparationService } from './preparation-service.js';
import type { SimulationProbeService } from './probe-service.js';

/**
 * A runner host's claim: one room for all four kinds of work. Preparations
 * take it first: a repository with no image can launch nothing, so a build
 * waiting behind runs holds up every launch after it. Probes next: a Brand
 * Vault research waits on each. Connector inspections next,
 * only for a runner that says it runs them: a person on the plugin page waits
 * on each. Runs get what is left.
 *
 * `inspections` is left out when there are none, so a runner from before
 * them still parses the answer.
 */
export async function claimRunnerWork(
  services: {
    readonly execution: SimulationExecutionService;
    readonly preparation: SimulationPreparationService;
    readonly probe: SimulationProbeService;
    readonly inspection: ConnectorInspectionRunnerService;
  },
  request: SimulationClaimRequest,
): Promise<SimulationClaimResponse> {
  const { runnerId, capacity, egressAddress } = request;
  const preparations = await services.preparation.claim(request);
  const probeRoom = capacity - preparations.length;
  const probes =
    probeRoom > 0
      ? await services.probe.claim({ runnerId, capacity: probeRoom })
      : [];
  const inspectionRoom = probeRoom - probes.length;
  const inspections =
    request.canInspect === true && inspectionRoom > 0
      ? await services.inspection.claim({
          runnerId,
          capacity: inspectionRoom,
        })
      : [];
  const room = inspectionRoom - inspections.length;
  return {
    preparations,
    probes,
    ...(inspections.length > 0 ? { inspections } : {}),
    assignments:
      room > 0
        ? await services.execution.claim({
            runnerId,
            capacity: room,
            egressAddress: egressAddress ?? null,
          })
        : [],
  };
}
