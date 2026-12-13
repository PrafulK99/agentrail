import {
  mintSimulationRunnerStamp,
  SIMULATION_RUNNER_STAMP_HEADER,
} from '@agentrail/simulation-tokens';
import {
  SIMULATION_INSPECTION_HEADER,
  simulationInspectionReportResponseSchema,
  simulationPersonaPageAnswerSchema,
  simulationClaimResponseSchema,
  simulationLeaseResponseSchema,
  simulationPreparationReportResponseSchema,
  simulationPreparationResolvedResponseSchema,
  simulationProbeReportResponseSchema,
  simulationReportResponseSchema,
  type SimulationClaimResponse,
  type SimulationInspectionHeartbeat,
  type SimulationInspectionReport,
  type SimulationInspectionReportResponse,
  type SimulationPersonaPage,
  type SimulationPersonaPageAnswer,
  type SimulationHeartbeat,
  type SimulationLeaseResponse,
  type SimulationPreparationHeartbeat,
  type SimulationPreparationReport,
  type SimulationPreparationReportResponse,
  type SimulationPreparationResolved,
  type SimulationPreparationResolvedResponse,
  type SimulationProbeHeartbeat,
  type SimulationProbeReport,
  type SimulationProbeReportResponse,
  type SimulationReport,
  type SimulationReportResponse,
} from '@agentrail/contracts';

/**
 * The only file in this application that knows the control plane is reachable
 * over HTTP.
 *
 * Every response is parsed against the shared shape before it is returned, per
 * the rule that outside data entering anywhere is a boundary: the control
 * plane is a different deployable, on a different release cadence, and a field
 * it changes must fail here rather than three layers in.
 *
 * Nothing here retries. Whether a failed claim should be waited out, and
 * whether a failed report should be sent again, are decisions about the run
 * and belong to the loop that owns it.
 *
 * **Every call carries a stamp, and never the secret it proves.** A stamp is
 * minted per request rather than once at startup, because what makes a
 * captured one worthless is how old it is: one reused for the life of the
 * process would be a bearer token with extra steps.
 */

export interface ControlClient {
  /**
   * Runs, preparations, install probes and, when `canInspect`, connector
   * inspections, out of one capacity.
   */
  claim(input: {
    runnerId: string;
    capacity: number;
    egressAddress: string | null;
    canInspect: boolean;
  }): Promise<SimulationClaimResponse>;
  heartbeat(input: SimulationHeartbeat): Promise<SimulationLeaseResponse>;
  report(input: SimulationReport): Promise<SimulationReportResponse>;
  preparationResolved(
    input: SimulationPreparationResolved,
  ): Promise<SimulationPreparationResolvedResponse>;
  preparationHeartbeat(
    input: SimulationPreparationHeartbeat,
  ): Promise<SimulationLeaseResponse>;
  preparationReport(
    input: SimulationPreparationReport,
  ): Promise<SimulationPreparationReportResponse>;
  probeHeartbeat(
    input: SimulationProbeHeartbeat,
  ): Promise<SimulationLeaseResponse>;
  probeReport(
    input: SimulationProbeReport,
  ): Promise<SimulationProbeReportResponse>;
  inspectionHeartbeat(
    input: SimulationInspectionHeartbeat,
  ): Promise<SimulationLeaseResponse>;
  inspectionReport(
    input: SimulationInspectionReport,
  ): Promise<SimulationInspectionReportResponse>;
  /** The persona's answer to a page of an inspection's sign-in. */
  inspectionPersona(
    inspectionId: string,
    page: SimulationPersonaPage,
  ): Promise<SimulationPersonaPageAnswer>;
}

/**
 * The control plane answered, and not with an outcome.
 *
 * `refused` is whether asking again could change that. A 4xx is an answer
 * about the request itself -- its stamp, its body, what it names -- and the
 * same request gets it every time; anything else is the control plane unable
 * to answer for now. Decided here because this is the file that knows what a
 * status is.
 */
export class ControlPlaneError extends Error {
  override readonly name = 'ControlPlaneError';
  readonly refused: boolean;

  constructor(
    path: string,
    readonly status: number,
    /** The API's id for the request, which finds the API's own log of it. */
    readonly requestId: string | null,
  ) {
    super(`${path} answered ${String(status)}`);
    this.refused = status >= 400 && status < 500;
  }
}

export interface ControlClientOptions {
  readonly baseUrl: string;
  readonly requestTimeoutMs: number;
  /** Shared with the control plane. It never crosses the wire. */
  readonly runnerSecret: string;
  /** Recorded against the attempt, and named in the stamp. */
  readonly runnerId: string;
  /** Injected so a test can show a stamp is minted per call, not once. */
  readonly now?: () => Date;
  /** Injected so a test drives this without a listening socket. */
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * One stamped POST to the control plane, its body JSON, and its answer's
 * body when the status is one of `expected`; any other status is a
 * `ControlPlaneError`. Shared by the simulation runner's client and the SDK
 * setup pool's (`setup-control-client.ts`), whose secret differs.
 */
export function stampedSender(options: ControlClientOptions) {
  return async (
    path: string,
    body: unknown,
    /** Answers that are outcomes rather than failures, and carry a body. */
    expected: readonly number[],
    extra: Readonly<Record<string, string>> = {},
    timeoutMs: number = options.requestTimeoutMs,
  ): Promise<unknown> => {
    const response = await (options.fetch ?? globalThis.fetch)(
      new URL(path, options.baseUrl),
      {
        method: 'POST',
        headers: {
          ...extra,
          'content-type': 'application/json',
          [SIMULATION_RUNNER_STAMP_HEADER]: mintSimulationRunnerStamp({
            secret: options.runnerSecret,
            runnerId: options.runnerId,
            issuedAt: (options.now ?? (() => new Date()))(),
          }),
        },
        body: JSON.stringify(body),
        // Every outbound call is bounded. A control plane that accepts a
        // connection and never answers would otherwise hold a run forever.
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!expected.includes(response.status)) {
      // The body is not read into the message: it is the control plane's
      // error envelope, and repeating it here would put a second, staler copy
      // of an error into this host's logs.
      throw new ControlPlaneError(
        path,
        response.status,
        response.headers.get('x-request-id'),
      );
    }
    return response.json();
  };
}

export function createControlClient(
  options: ControlClientOptions,
): ControlClient {
  const send = stampedSender(options);

  return {
    async claim(input) {
      // An older control plane refuses a claim naming a field it does not
      // know, so `canInspect` is sent only when it is true.
      const { canInspect, ...rest } = input;
      const body = await send(
        '/internal/simulations/claim',
        canInspect ? { ...rest, canInspect } : rest,
        [200],
      );
      return simulationClaimResponseSchema.parse(body);
    },
    async heartbeat(input) {
      // 409 is how a lease that moved on is reported, which is an answer.
      const body = await send(
        '/internal/simulations/heartbeat',
        input,
        [200, 409],
      );
      return simulationLeaseResponseSchema.parse(body);
    },
    async report(input) {
      const body = await send(
        '/internal/simulations/report',
        input,
        [200, 409],
      );
      return simulationReportResponseSchema.parse(body);
    },
    async preparationResolved(input) {
      // A lease that moved on is an answer here too, whichever status the
      // control plane gives it: the body says `lost` either way.
      const body = await send(
        '/internal/simulations/preparations/resolved',
        input,
        [200, 409],
      );
      return simulationPreparationResolvedResponseSchema.parse(body);
    },
    async preparationHeartbeat(input) {
      const body = await send(
        '/internal/simulations/preparations/heartbeat',
        input,
        [200, 409],
      );
      return simulationLeaseResponseSchema.parse(body);
    },
    async preparationReport(input) {
      const body = await send(
        '/internal/simulations/preparations/report',
        input,
        [200, 409],
      );
      return simulationPreparationReportResponseSchema.parse(body);
    },
    async probeHeartbeat(input) {
      const body = await send(
        '/internal/simulations/probes/heartbeat',
        input,
        [200, 409],
      );
      return simulationLeaseResponseSchema.parse(body);
    },
    async probeReport(input) {
      const body = await send(
        '/internal/simulations/probes/report',
        input,
        [200, 409],
      );
      return simulationProbeReportResponseSchema.parse(body);
    },
    async inspectionHeartbeat(input) {
      const body = await send(
        '/internal/simulations/inspections/heartbeat',
        input,
        [200, 409],
      );
      return simulationLeaseResponseSchema.parse(body);
    },
    async inspectionReport(input) {
      const body = await send(
        '/internal/simulations/inspections/report',
        input,
        [200, 409],
      );
      return simulationInspectionReportResponseSchema.parse(body);
    },
    async inspectionPersona(inspectionId, page) {
      const body = await send(
        '/internal/simulations/inspections/persona',
        page.purpose === 'consent_button'
          ? { ...page, acceptsNullNode: true }
          : page,
        [200],
        { [SIMULATION_INSPECTION_HEADER]: inspectionId },
        // The persona waits on a model, past an ordinary call's timeout.
        PERSONA_TIMEOUT_MS,
      );
      return simulationPersonaPageAnswerSchema.parse(body);
    },
  };
}

/**
 * How long a persona page question may take: the API's persona deadline
 * (`PERSONA_DEADLINE_MS`, 330 s), inside which the API waits out the
 * model's rate limits and answers with the last refusal.
 */
const PERSONA_TIMEOUT_MS = 330_000;
