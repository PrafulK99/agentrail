import { z } from 'zod';

/**
 * What the runner and the control plane exchange for a connector inspection
 * (runtime LLD 26): a plugin's MCP server signed in to with a workspace's test
 * account and read, so the API can score it against a directory's rules.
 *
 * As with a probe, nothing here names a tenant: the runner holds an
 * inspection id, and the control plane maps it to its workspace itself. The
 * runner reports what it read, raw; the API scores it. The access token the
 * runner mints lives only in its memory: no field here can carry one.
 */

const time = z.iso.datetime({ offset: true });
const runnerId = z.string().min(1).max(255);

/**
 * Where the authorization server sends the browser back with the code. Nothing
 * listens there: the runner reads the code from the browser's navigation to
 * it, over CDP. Our hosted client metadata document names this exact URI.
 */
export const INSPECTION_REDIRECT_URI = 'http://127.0.0.1/callback';

/**
 * The header naming the inspection on the runner's persona call, beside the
 * page the body carries in the persona route's own shape.
 */
export const SIMULATION_INSPECTION_HEADER = 'x-argus-inspection';

/**
 * How the runner signs in: with nothing (a server that asks for no sign-in,
 * or one with no test account saved, which it still reads the sign-in
 * metadata of), a test key sent as a bearer token, or a test login it signs
 * in with in a browser.
 */
export const simulationInspectionCredentialSchema = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('none') }).strict(),
    z.object({ kind: z.literal('api_key'), key: z.string().min(1) }).strict(),
    z
      .object({
        kind: z.literal('login'),
        login: z.string().min(1),
        password: z.string().min(1),
      })
      .strict(),
  ],
);

/** An OAuth client registered for one plugin at one authorization server. */
export const simulationInspectionClientSchema = z
  .object({
    issuer: z.string().min(1).max(2048),
    clientId: z.string().min(1).max(2048),
    clientSecret: z.string().min(1).nullable(),
  })
  .strict();

/** One inspection, handed out under a lease like a probe. */
export const simulationInspectionAssignmentSchema = z
  .object({
    inspectionId: z.uuid(),
    serverUrl: z.url({ protocol: /^https?$/ }),
    credential: simulationInspectionCredentialSchema,
    /**
     * The clients already registered for this plugin, one per authorization
     * server. The runner registers a new one only at a server with none here.
     */
    clients: z.array(simulationInspectionClientSchema),
    /**
     * Our client metadata document, for a server that reads one; null where
     * the API has no public address to serve it from.
     */
    clientMetadataUrl: z.url({ protocol: /^https$/ }).nullable(),
    /** Public pages read for their status and whether they have a body. */
    pages: z.array(z.url({ protocol: /^https?$/ })),
    leaseExpiresAt: time,
  })
  .strict();

export const simulationInspectionHeartbeatSchema = z
  .object({ runnerId, inspectionId: z.uuid() })
  .strict();

/**
 * How the runner's work ended, as facts it holds: it read everything
 * (`inspected`), or one of the steps it names stopped it. `server_invalid` is
 * an MCP server that answered, but not as an MCP server: a page, JSON that is
 * no MCP answer, a handshake the client cannot read. `time_limit` is the
 * runner's own budget; `runner_failed` is a fault of ours, logged in full on
 * the runner; `private_address` is an address the check refused to reach.
 */
export const SIMULATION_INSPECTION_OUTCOMES = [
  'inspected',
  'second_factor',
  'consent_not_found',
  'registration_refused',
  'sign_in_failed',
  'server_unreachable',
  'server_invalid',
  'private_address',
  'time_limit',
  'runner_failed',
] as const;
export const simulationInspectionOutcomeSchema = z.enum(
  SIMULATION_INSPECTION_OUTCOMES,
);

/** One HTTP read, raw: a metadata document keeps its body. */
const httpReadSchema = z
  .object({
    url: z.string().min(1),
    status: z.number().int().min(100).max(599).nullable(),
    body: z.string().nullable(),
  })
  .strict();

const headerSchema = z
  .object({ name: z.string().min(1), value: z.string() })
  .strict();

/** How the runner came to hold a client at the authorization server. */
export const SIMULATION_INSPECTION_REGISTRATIONS = [
  'client_metadata_document',
  'stored',
  'registered',
  'refused',
] as const;

export const simulationInspectionReportSchema = z
  .object({
    runnerId,
    inspectionId: z.uuid(),
    outcome: simulationInspectionOutcomeSchema,
    /** The server's answer to an initialize sent with no credential. */
    challenge: z
      .object({
        status: z.number().int().min(100).max(599).nullable(),
        headers: z.array(headerSchema),
      })
      .strict()
      .nullable(),
    /** The sign-in metadata documents read, in the order they were read. */
    metadata: z.array(httpReadSchema),
    registration: z
      .object({
        kind: z.enum(SIMULATION_INSPECTION_REGISTRATIONS),
        /** The registration endpoint's status, for `registered` and `refused`. */
        status: z.number().int().min(100).max(599).nullable(),
      })
      .strict()
      .nullable(),
    /** A client this inspection registered, for the API to keep. */
    registeredClient: simulationInspectionClientSchema.nullable(),
    /** Each MCP answer in order: initialize, then every page of each list. */
    mcp: z
      .array(
        z
          .object({
            method: z.string().min(1),
            result: z.record(z.string(), z.unknown()),
          })
          .strict(),
      )
      .nullable(),
    pages: z.array(
      z
        .object({
          url: z.string().min(1),
          status: z.number().int().min(100).max(599).nullable(),
          nonEmpty: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();

export const simulationInspectionReportResponseSchema = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('recorded') }).strict(),
    z.object({ kind: z.literal('lost') }).strict(),
  ],
);

export type SimulationInspectionCredential = z.infer<
  typeof simulationInspectionCredentialSchema
>;
export type SimulationInspectionClient = z.infer<
  typeof simulationInspectionClientSchema
>;
export type SimulationInspectionAssignment = z.infer<
  typeof simulationInspectionAssignmentSchema
>;
export type SimulationInspectionHeartbeat = z.infer<
  typeof simulationInspectionHeartbeatSchema
>;
export type SimulationInspectionOutcome = z.infer<
  typeof simulationInspectionOutcomeSchema
>;
export type SimulationInspectionReport = z.infer<
  typeof simulationInspectionReportSchema
>;
export type SimulationInspectionReportResponse = z.infer<
  typeof simulationInspectionReportResponseSchema
>;
