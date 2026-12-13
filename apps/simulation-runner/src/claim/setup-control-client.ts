import {
  sdkSetupClaimResponseSchema,
  sdkSetupRunnerReportResponseSchema,
  simulationLeaseResponseSchema,
  type SdkSetupClaimResponse,
  type SdkSetupHeartbeat,
  type SdkSetupRunnerReport,
  type SdkSetupRunnerReportResponse,
  type SimulationLeaseResponse,
} from '@agentrail/contracts';

import { stampedSender, type ControlClientOptions } from './control-client.js';

/**
 * What a setup-pool runner asks the control plane, under
 * `/internal/sdk-setup/*`: an attempt, that it is still working on it, and how it ended. Each
 * call is stamped as a simulation runner's is, with the setup pool's own
 * secret (`SDK_SETUP_RUNNER_SECRET`), which no simulation route accepts.
 * Every answer is parsed against the shared shape before it is returned.
 */
export interface SetupControlClient {
  claim(input: { readonly runnerId: string }): Promise<SdkSetupClaimResponse>;
  heartbeat(input: SdkSetupHeartbeat): Promise<SimulationLeaseResponse>;
  report(input: SdkSetupRunnerReport): Promise<SdkSetupRunnerReportResponse>;
}

export function createSetupControlClient(
  options: ControlClientOptions,
): SetupControlClient {
  const send = stampedSender(options);
  return {
    async claim(input) {
      const body = await send('/internal/sdk-setup/claim', input, [200]);
      return sdkSetupClaimResponseSchema.parse(body);
    },
    async heartbeat(input) {
      // 409 is how a lease that moved on is answered, which is an answer.
      const body = await send(
        '/internal/sdk-setup/heartbeat',
        input,
        [200, 409],
      );
      return simulationLeaseResponseSchema.parse(body);
    },
    async report(input) {
      const body = await send('/internal/sdk-setup/report', input, [200, 409]);
      return sdkSetupRunnerReportResponseSchema.parse(body);
    },
  };
}
