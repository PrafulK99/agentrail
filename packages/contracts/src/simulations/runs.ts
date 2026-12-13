import { z } from 'zod';

import {
  simulationArtifactKindSchema,
  simulationRunEndingSchema,
  simulationStageSchema,
} from './closed-values.js';
import { browserStateSchema } from '../brand-vaults/attempts.js';
import { workflowBrowserSetupSchema } from '../workflows.js';
import { simulationInspectionAssignmentSchema } from './inspections.js';
import { recordPartsSchema } from './record.js';

/**
 * What the runner and the control plane exchange, declared once and parsed at
 * both ends.
 *
 * Two shapes declared independently on each side is a drift bug waiting for
 * the first field addition, and a shared runtime package is where anything
 * awkward ends up. This package is fenced to Zod, so it cannot become one.
 *
 * **What is absent here is the enforcement of the prompt-record rule.** No prompt id, no
 * workspace name, no organization, no competitor list, no criteria. The runner
 * cannot develop product knowledge because it is never handed any, and that is
 * enforced by what crosses the wire rather than by a rule someone remembers.
 * It is also why nothing here carries a tenant: the runner holds a run id and
 * an execution id, and the control plane maps those to their workspace itself,
 * so a runner cannot assert a tenant it was not given.
 */

/**
 * The folder the runner mounts a run's project at inside the agent's
 * container. The journey reads the files a step opened relative to it.
 */
export const SIMULATION_PROJECT_FOLDER = '/workspace';

const time = z.iso.datetime({ offset: true });
const runnerId = z.string().min(1).max(255);

/** Both git object formats, and nothing else. */
const commit = z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/);

/**
 * How much room the caller has right now. The control plane does not know how
 * many runner hosts exist, which is what makes a second one additive: a host
 * that is not asking gets nothing.
 */
export const simulationClaimRequestSchema = z
  .object({
    runnerId,
    capacity: z.number().int().min(1).max(64),
    /**
     * The machine's public address, written to every execution this claim
     * creates so run truth can confirm a request came from this machine. Null
     * when the runner could not read it, and absent from older runners.
     */
    egressAddress: z.ipv4().nullable().optional(),
    /**
     * This runner can run connector inspections. An older runner never says
     * so, and is never handed one: its claim response parses no
     * `inspections`.
     */
    canInspect: z.boolean().optional(),
  })
  .strict();

/**
 * The code the run starts from: a prepared repository image, which holds the
 * repository at one commit with its setup command already run, and that
 * commit. Both were frozen when the run was launched, so every attempt of a
 * run starts from the same code.
 */
export const simulationPreparedCodeSchema = z
  .object({
    /** A digest, never a tag, for the same reason as `image`. */
    preparedImage: z.string().min(1).max(512),
    commit,
  })
  .strict();

/**
 * Where a container on a runner host reaches the credential gateway. The
 * runner hands it to the run's network proxy, which lets connections to it
 * straight out: model calls are the gateway's to record, and passing them
 * through the proxy would add a step to every one.
 */
export const simulationGatewayAddressSchema = z
  .object({
    host: z.string().min(1).max(255),
    port: z.number().int().min(1).max(65535),
  })
  .strict();

export type SimulationGatewayAddress = z.infer<
  typeof simulationGatewayAddressSchema
>;

const DEFAULT_PORTS: Readonly<Record<string, number>> = {
  'http:': 80,
  'https:': 443,
};

/**
 * A gateway address that is neither http nor https. It is read once, at
 * startup, so it is a setting to fix rather than an answer to anyone.
 */
export class SimulationGatewayAddressError extends Error {
  override readonly name = 'SimulationGatewayAddressError';
}

/**
 * The gateway's host and port, from the base URL every container is handed
 * for it. A URL with no port has its scheme's.
 */
export function simulationGatewayAddress(
  baseUrl: string,
): SimulationGatewayAddress {
  const url = new URL(baseUrl);
  const port =
    url.port === ''
      ? Object.hasOwn(DEFAULT_PORTS, url.protocol)
        ? DEFAULT_PORTS[url.protocol]
        : undefined
      : Number(url.port);
  if (port === undefined) {
    throw new SimulationGatewayAddressError(
      `the credential gateway's address ${baseUrl} is neither http nor https`,
    );
  }
  return { host: url.hostname, port };
}

/**
 * A request the run's proxy container sends to the product, for a seed or a
 * state read. It carries the placeholder, never the key: the proxy swaps it
 * on the product's hosts.
 */
export const simulationProductRequestSchema = z
  .object({
    method: z.string().min(1),
    url: z.url(),
    headers: z.record(z.string().min(1), z.string()),
    body: z.string().optional(),
  })
  .strict();

/**
 * The product's MCP server, as the agent's configuration names it: a remote
 * server by its URL, or a local one by its command. A server taking a key
 * gets the placeholder.
 */
export const simulationMcpServerSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.enum(['http', 'sse']),
      url: z.url(),
      headers: z.record(z.string().min(1), z.string()).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('stdio'),
      /** The program to start, found on the agent's PATH. */
      command: z.string().min(1),
      /** What it is started with: `npx -y @ledgerline/mcp` is `npx` and these. */
      args: z.array(z.string()).optional(),
      env: z.record(z.string().min(1), z.string()).optional(),
    })
    .strict(),
]);

/** A rule's mode: `mark` records that it matched; `apply` changes the exchange. */
export const SIMULATION_PROXY_RULE_MODES = ['mark', 'apply'] as const;
export const simulationProxyRuleModeSchema = z.enum(
  SIMULATION_PROXY_RULE_MODES,
);
export type SimulationProxyRuleMode = z.infer<
  typeof simulationProxyRuleModeSchema
>;

/**
 * What every rule carries:
 * its own mode, and whether an exchange it matched is reach, so a run that
 * requested it counts in a test's result. Recommendations' rules are all
 * reach rules; a PR check's npm metadata `replace` is not (an agent can read
 * the metadata and still install a version its lockfile pins).
 */
const ruleCommon = {
  id: z.string().min(1),
  mode: simulationProxyRuleModeSchema,
  reach: z.boolean(),
};

/**
 * One way a test side's product differs from the live one.
 * `patch` swaps the rule's
 * passages into the live response, each `before` found exactly once in the
 * decoded body, or serves the live response untouched; `replace` answers the
 * request with the rule's content and never calls the live product (a new
 * file, a build's npm metadata); `route` sends a request for the host (under
 * the path prefix) to another origin, path and query kept, so a run reaches a
 * real preview under the normal address. A rule in `mark` mode only records
 * that it matched and whether it would have applied.
 */
export const simulationProxyRuleSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...ruleCommon,
    kind: z.literal('patch'),
    method: z.string().min(1),
    url: z.url(),
    passages: z
      .array(z.strictObject({ before: z.string().min(1), after: z.string() }))
      .min(1),
  }),
  z.strictObject({
    ...ruleCommon,
    kind: z.literal('replace'),
    method: z.string().min(1),
    url: z.url(),
    status: z.number().int().min(100).max(599),
    contentType: z.string().min(1),
    body: z.string(),
  }),
  z.strictObject({
    ...ruleCommon,
    kind: z.literal('route'),
    /** Matched without case, without a port. */
    host: z.string().min(1),
    /** That path and the paths under it; absent matches every path. */
    pathPrefix: z.string().startsWith('/').optional(),
    /** The origin requests go to: scheme, host and port only. */
    to: z.url(),
    /**
     * With `reach`, only these paths are reach: a docs route sends the whole
     * site to the preview, but a run that read only unchanged pages did not
     * reach the change. Absent: every matched path is.
     */
    reachPaths: z.array(z.string().startsWith('/')).min(1).optional(),
  }),
]);
export type SimulationProxyRule = z.infer<typeof simulationProxyRuleSchema>;

/**
 * What the run's proxy container is given (runtime LLD 3.1). The runner never
 * reads it: it hands it to that container's environment as one JSON value.
 */
export const simulationProxyInputSchema = z
  .object({
    /** The run's base URL at the gateway; it holds the run token. */
    personaBaseUrl: z.url(),
    /** Only when the key is swapped in by the proxy. */
    keySwap: z
      .object({
        placeholder: z.string().min(1),
        value: z.string().min(1),
        hosts: z.array(z.string().min(1)).min(1),
      })
      .strict()
      .optional(),
    /** Optional list of placeholder->secret swaps when multiple runtime credentials apply. */
    keySwaps: z
      .array(
        z
          .object({
            placeholder: z.string().min(1),
            value: z.string().min(1),
            hosts: z.array(z.string().min(1)).min(1),
          })
          .strict(),
      )
      .optional(),
    /** A stored test login, signed in before the agent starts. */
    signIn: z
      .object({
        url: z.url(),
        login: z.string().min(1),
        password: z.string().min(1),
      })
      .strict()
      .optional(),
    /**
     * The signed-in browser state getting in saved for the login, restored
     * before the agent starts instead of a sign-in (runtime-and-capture LLD
     * A-D2). Never together with `signIn`.
     */
    browserState: browserStateSchema
      .extend({ login: z.string().min(1) })
      .optional(),
    /**
     * The harmless read a sign-in token was accepted with when it was saved,
     * sent before the agent starts with the placeholder the proxy swaps; a
     * 401 or 403 means the token no longer works (LLD A-D7).
     */
    tokenCheck: z
      .object({
        method: z.string().min(1),
        url: z.url(),
        headers: z.record(z.string().min(1), z.string()),
      })
      .strict()
      .optional(),
    /**
     * The product's hosts, without ports: the network record keeps an
     * exchange's headers and bodies only on these, and a failed response's
     * body on every host. `*` keeps them on every host.
     */
    productHosts: z.array(z.string().min(1)),
    /**
     * Agentrail's Self-Test token for the product's Actor Trust workspace:
     * the proxy sends it as `X-Agentrail-Self-Test` on decrypted requests
     * whose TLS server name is one of `productHosts` named outright (never
     * `*`), so the product's checkpoint keeps this run out of its graph.
     * Never on another host: not a model provider, not a third party.
     */
    selfTestToken: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9._-]+$/u)
      .optional(),
    /** In order, before the agent starts. */
    seedRequests: z.array(simulationProductRequestSchema),
    /** After the agent stops; each keyed by its state-read signal. */
    stateReads: z.array(
      simulationProductRequestSchema.extend({ key: z.string().min(1) }),
    ),
    /**
     * A test side's rules; empty on every run that is not a test run. The
     * runner moves them to a file in the proxy container, since a whole file
     * can pass the 128 KiB limit of one environment string.
     */
    rules: z.array(simulationProxyRuleSchema),
  })
  .strict()
  .refine((input) => !(input.signIn && input.browserState), {
    message: 'A run signs in or restores a saved state, never both.',
    path: ['browserState'],
  });

/**
 * The cause of a run that could not start because the test account's saved
 * sign-in (its browser state, or its sign-in token) no longer works:
 * `argus-setup prepare` exited 5. The runner writes it and the API reads it
 * to clear the state and ask getting in to renew it, so both take these words
 * from here.
 */
export const SAVED_SIGN_IN_STALE =
  "The run could not start: the test account's saved sign-in no longer works.";

/**
 * One run, handed out under a lease. Exactly this crosses the wire.
 */
export const simulationAssignmentSchema = z
  .object({
    runId: z.uuid(),
    executionId: z.uuid(),
    promptText: z.string().min(1),
    /** A digest, never a tag: two runs of one tag are comparable by accident. */
    image: z.string().min(1).max(512),
    /** Passed to the agent and never validated against anything. */
    model: z.string().min(1).max(255),
    repository: simulationPreparedCodeSchema.optional(),
    timeBudgetSeconds: z.number().int().positive(),
    /**
     * Set inside the container verbatim. The runner holds no agent vocabulary:
     * whichever component resolved the image also resolved the variable names
     * that image's agent expects, and the runner never reads one of them.
     *
     * It carries the run token and the address of the credential gateway.
     * Neither is a secret: the token is worth nothing outside its own attempt
     * or after its expiry, and the keys runs use are in the gateway, off the
     * host we have deliberately allowed arbitrary code to run on. That is the credential rule, and
     * this field is where it is kept.
     */
    environment: z.record(z.string().min(1).max(255), z.string()),
    /** Where the gateway named in `environment` is. */
    gateway: simulationGatewayAddressSchema,
    /**
     * When the credential in `environment` stops working.
     *
     * The runner cannot read it -- the token is opaque to it, deliberately --
     * and it needs it, because model access is now a network service with an
     * expiry rather than a value on the host. A container started so late
     * that its credential dies mid-run produces an agent that fails at its
     * own request, and the run rules forbid recording our own timing as the
     * agent's failure.
     */
    credentialExpiresAt: time,
    /** `records/<run>/<execution>/`. The runner never invents one. */
    recordPrefix: z.string().min(1).max(1024),
    /**
     * `live/<run>/<execution>/`: where the runner keeps the agent's log while
     * it works, so the run can be read before it ends. Removed once the
     * ending is accepted.
     */
    livePrefix: z.string().min(1).max(1024),
    /** When this lease dies unless a heartbeat extends it. */
    leaseExpiresAt: time,
    /** The workflow version's overlay tar, in the record bucket. */
    overlayKey: z.string().min(1).max(1024).optional(),
    /** Written as `/input/mcp.json` when the MCP server is preinstalled. */
    mcpConfig: z
      .object({
        mcpServers: z.record(z.string().min(1), simulationMcpServerSchema),
      })
      .strict()
      .optional(),
    /**
     * The workflow version's browser setup, when it names one. The runner
     * starts the browser image it was deployed with and records that image's
     * digest in the run's record.
     */
    browserSetup: workflowBrowserSetupSchema.optional(),
    proxy: simulationProxyInputSchema,
    /**
     * Every exact value the stored record must not hold: the run token, the
     * key (and, for a `basic` surface, the base64 credential it is sent as),
     * the password. Each is replaced by a marker of the same length.
     * The API gives them; the runner does not guess which are secret.
     */
    secretValues: z.array(z.string().min(1)),
  })
  .strict();

/**
 * One repository to prepare, handed out under a lease like a run.
 *
 * The runner resolves `ref` to a commit and says which; the control plane
 * answers whether that needs a build. Only then does the runner clone, run
 * the setup command as the agent's user on the current base image, and push
 * the result. Nothing here names a tenant.
 */
export const simulationPreparationAssignmentSchema = z
  .object({
    /** This build's own id; a report carrying an older one is refused. */
    preparationId: z.uuid(),
    url: z.url(),
    ref: z.string().min(1),
    /** Absent: the image holds the repository's files only. */
    setupCommand: z.string().min(1).optional(),
    leaseExpiresAt: time,
  })
  .strict();

/**
 * One CLI release to install and read the help of (runtime LLD 11), handed
 * out under a lease like a preparation. Platform data: nothing here names a
 * tenant. The runner installs it with `installCommand` as the agent's user in
 * `image`, the catalogue's do-nothing image, and reads `<cli> --help`.
 */
export const simulationProbeAssignmentSchema = z
  .object({
    probeId: z.uuid(),
    /** A digest, never a tag, as a run's. */
    image: z.string().min(1).max(512),
    installCommand: z.string().min(1),
    cli: z.string().min(1),
    leaseExpiresAt: time,
  })
  .strict();

/**
 * Preparations come first: a run can only be launched from a repository that
 * has an image, so a build waiting behind runs holds up the launches after it.
 * Probes come next: the Brand Vault research waiting on one is a customer's.
 * Inspections next: a person on the plugin page is waiting on each.
 *
 * `inspections` is absent when there are none, so a runner from before
 * inspections, whose own copy of this shape is strict, still parses a claim.
 */
export const simulationClaimResponseSchema = z
  .object({
    assignments: z.array(simulationAssignmentSchema).max(64),
    preparations: z.array(simulationPreparationAssignmentSchema),
    probes: z.array(simulationProbeAssignmentSchema),
    inspections: z.array(simulationInspectionAssignmentSchema).optional(),
  })
  .strict();

export const simulationProbeHeartbeatSchema = z
  .object({ runnerId, probeId: z.uuid() })
  .strict();

/**
 * One `--help` output: `commandPath` is empty for `<cli> --help` and names
 * the subcommand for `<cli> <sub> --help`.
 */
export const simulationProbeOutputSchema = z
  .object({
    commandPath: z.array(z.string().min(1)),
    helpText: z.string(),
  })
  .strict();

/**
 * How a probe ended: its outputs, or the cause in the installer's own words
 * (database design 5.6), which the Brand Vault reads.
 */
export const simulationProbeReportSchema = z.discriminatedUnion('outcome', [
  z
    .object({
      runnerId,
      probeId: z.uuid(),
      outcome: z.literal('probed'),
      outputs: z.array(simulationProbeOutputSchema).min(1),
    })
    .strict(),
  z
    .object({
      runnerId,
      probeId: z.uuid(),
      outcome: z.literal('failed'),
      cause: z.string().min(1),
    })
    .strict(),
]);

export const simulationProbeReportResponseSchema = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('recorded') }).strict(),
    z.object({ kind: z.literal('lost') }).strict(),
  ],
);

/** The commit the ref resolved to, before anything is cloned. */
export const simulationPreparationResolvedSchema = z
  .object({ runnerId, preparationId: z.uuid(), commit })
  .strict();

/**
 * `build`; `unchanged` when the commit is the one the repository's image
 * already holds and nothing else asked for a rebuild, which ends the
 * preparation; `lost` when this build is no longer the repository's current
 * one.
 */
export const simulationPreparationResolvedResponseSchema = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('build') }).strict(),
    z.object({ kind: z.literal('unchanged') }).strict(),
    z.object({ kind: z.literal('lost') }).strict(),
  ],
);

export const simulationPreparationHeartbeatSchema = z
  .object({ runnerId, preparationId: z.uuid() })
  .strict();

/**
 * How a preparation ended. A failure is only that: the failing tool's own
 * words stay in the runner's log, where we read them.
 */
export const simulationPreparationReportSchema = z.discriminatedUnion(
  'outcome',
  [
    z
      .object({
        runnerId,
        preparationId: z.uuid(),
        outcome: z.literal('built'),
        commit,
        /** Where the image was pushed, without a tag. */
        imageReference: z.string().min(1),
        imageDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
      })
      .strict(),
    z
      .object({
        runnerId,
        preparationId: z.uuid(),
        outcome: z.literal('failed'),
      })
      .strict(),
  ],
);

export const simulationPreparationReportResponseSchema = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('recorded') }).strict(),
    z.object({ kind: z.literal('lost') }).strict(),
  ],
);

/**
 * Sent on a timer and on every stage change, so a value known early is
 * recorded early rather than waiting for an ending that may never be sent.
 */
export const simulationHeartbeatSchema = z
  .object({
    runnerId,
    /**
     * The execution alone addresses the attempt, the run and the workspace.
     * The runner does not send its run id back: a second identifier it could
     * get wrong is a disagreement to resolve, and there is nothing the control
     * plane would learn from it that the execution row does not already say.
     */
    executionId: z.uuid(),
    stage: simulationStageSchema,
    /** When the stage was entered, from the runner's clock. */
    enteredAt: time,
  })
  .strict();

/**
 * A lease is alive, or it is not. A runner whose lease was swept stops rather
 * than spending a provider's money on a run that now belongs to someone else.
 */
export const simulationLeaseResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('held'), leaseExpiresAt: time }).strict(),
  z.object({ kind: z.literal('lost') }).strict(),
]);

export const simulationArtifactReportSchema = z
  .object({
    kind: simulationArtifactKindSchema,
    storageKey: z.string().min(1).max(1024),
    /**
     * A string because a run places no ceiling on what it may produce, and a
     * count past `Number.MAX_SAFE_INTEGER` silently loses precision as a
     * number. Range-checked here rather than left to the column: a digit
     * string this large is a malformed report, and the boundary is where a
     * malformed report is refused.
     */
    byteCount: z
      .string()
      .regex(/^\d{1,19}$/)
      .refine((value) => BigInt(value) <= 9223372036854775807n, {
        message: 'byteCount is larger than the column can hold',
      }),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export const simulationStageReportSchema = z
  .object({ stage: simulationStageSchema, enteredAt: time })
  .strict();

/**
 * One message, at the end. Not a stream of updates.
 *
 * `parts` says, for each part of the record, whether it was stored, with the
 * customer's sentence for one that was not: one value per part rather than
 * one flag, so a run with no browser is not incomplete for lacking one.
 */
export const simulationReportSchema = z
  .object({
    runnerId,
    executionId: z.uuid(),
    ending: simulationRunEndingSchema,
    /**
     * What the customer reads about how the run ended. For an ending of the
     * agent's -- `finished`, `agent_failed`, `time_limit_reached` -- its own
     * exit or the budget it reached, which are the run's evidence. For one of
     * ours -- `could_not_start`, `interrupted` -- a fixed sentence: what
     * actually went wrong (Docker's words, a path on the runner, a gateway's
     * answer) is in the runner's logs and Sentry, never here. Never invented,
     * and never capped: a report refused for its length loses the ending and
     * gets the agent run again.
     */
    endingCause: z.string().min(1),
    endedAt: time,
    stages: z.array(simulationStageReportSchema).max(16),
    /** The commit its prepared image holds. Absent for a no-repository run. */
    repositoryCommit: commit.optional(),
    /** What the agent said about itself. Absent if it never got that far. */
    agentReportedVersion: z.string().min(1).max(255).optional(),
    /**
     * Unbounded, deliberately. No ceiling is placed on how much a
     * run may produce, and limits arrive only when a real run demonstrates a
     * real problem -- never by pre-declaring what a run is allowed to do. V1
     * pre-named every artifact against a closed equation capped at an
     * unexamined 128, which capped an agent run at five minutes.
     *
     * A cap here would not have held anything back either: the objects are
     * already in storage by the time this is sent, so refusing the report
     * would lose the ending and orphan every one of them. What bounds this in
     * practice is the route's body limit, and a report too large for that is
     * a run whose record is worth looking at rather than one to refuse.
     */
    artifacts: z.array(simulationArtifactReportSchema),
    parts: recordPartsSchema,
    /** The runner host's CPU count. */
    cpus: z.number().int().positive(),
    /** The runner host's total memory, in bytes, as digits. */
    memoryBytes: z
      .string()
      .regex(/^\d{1,19}$/)
      .refine((value) => BigInt(value) <= 9223372036854775807n, {
        message: 'memoryBytes is larger than the column can hold',
      }),
  })
  .strict();

/**
 * `recorded` and `replayed` are both success: a report that was delivered and
 * then lost its response is re-sent, and re-sending must not produce a second
 * ending. `lost` is the stale holder, whose report is refused because the run
 * belongs to a later attempt.
 */
export const simulationReportResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('recorded') }).strict(),
  z.object({ kind: z.literal('replayed') }).strict(),
  z.object({ kind: z.literal('lost') }).strict(),
]);

const tokenCount = z.number().int().nonnegative();

/**
 * What one provider call spent, as the credential gateway read it from the
 * provider's own answer, sent when the call ends. The execution and provider
 * are the ones the call's run token named; the model is the one the provider
 * says served it, which is not always the run's.
 */
export const simulationUsageReportSchema = z
  .object({
    executionId: z.uuid(),
    provider: z.string().min(1),
    model: z.string().min(1),
    /** Input read neither from the cache nor written to it. */
    inputTokens: tokenCount,
    outputTokens: tokenCount,
    cacheReadTokens: tokenCount,
    cacheWriteTokens: tokenCount,
    /**
     * How many of the output tokens were the model's reasoning: a part of
     * `outputTokens`, never added to it. Null when the provider did not say.
     */
    reasoningTokens: tokenCount.nullable(),
    /**
     * The gateway's time when the provider began answering this operation:
     * an HTTP call's successful 2xx headers, or a WebSocket response's first
     * event. A refusal recorded before it is one the agent got past.
     */
    answeredAt: time,
    /**
     * Whether the operation reached its provider's completion event. Usage
     * read from a stream that then broke is not completed.
     */
    completed: z.boolean(),
  })
  .strict();

/** `unknown_execution` is refused for good: no attempt by that id exists. */
export const simulationUsageReportResponseSchema = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('recorded') }).strict(),
    z.object({ kind: z.literal('unknown_execution') }).strict(),
    /**
     * An SDK setup attempt's report with no call id: its spend could not be
     * counted once, so it is refused. The gateway reads only the status.
     */
    z.object({ kind: z.literal('call_id_missing') }).strict(),
  ],
);

/**
 * Why the AI model provider refused a call. `rate_limit` and `overload` pass;
 * `credit` and `quota` last until someone tops up or raises them.
 */
export const simulationProviderRefusalReasonSchema = z.enum([
  'rate_limit',
  'overload',
  'credit',
  'quota',
]);

/**
 * A call the AI model provider refused, as the credential gateway saw it,
 * sent when the gateway starts waiting out a rate limit, before it forwards a
 * final refusal, and when it reads one inside a stream. `at` is the gateway's
 * time for the refusal. The execution and provider are the ones the call's
 * run token named.
 */
export const simulationProviderRefusalSchema = z
  .object({
    executionId: z.uuid(),
    provider: z.string().min(1),
    /** The provider's HTTP status, or the stream's own when it sent one. */
    status: z.int(),
    reason: simulationProviderRefusalReasonSchema,
    at: time,
    /**
     * Earliest time to try again, from the provider's retry hint or the
     * gateway's backoff fallback. Absent for final refusals (`credit`,
     * `quota`) and older gateway senders.
     */
    retryAt: time.optional(),
  })
  .strict();

/** `unknown_execution` is refused for good: no attempt by that id exists. */
export const simulationProviderRefusalResponseSchema =
  simulationUsageReportResponseSchema;

export type SimulationClaimRequest = z.infer<
  typeof simulationClaimRequestSchema
>;
export type SimulationAssignment = z.infer<typeof simulationAssignmentSchema>;
export type SimulationClaimResponse = z.infer<
  typeof simulationClaimResponseSchema
>;
export type SimulationHeartbeat = z.infer<typeof simulationHeartbeatSchema>;
export type SimulationLeaseResponse = z.infer<
  typeof simulationLeaseResponseSchema
>;
export type SimulationReport = z.infer<typeof simulationReportSchema>;
export type SimulationReportResponse = z.infer<
  typeof simulationReportResponseSchema
>;
export type SimulationArtifactReport = z.infer<
  typeof simulationArtifactReportSchema
>;
export type SimulationStageReport = z.infer<typeof simulationStageReportSchema>;
export type SimulationProductRequest = z.infer<
  typeof simulationProductRequestSchema
>;
export type SimulationMcpServer = z.infer<typeof simulationMcpServerSchema>;
export type SimulationProxyInput = z.infer<typeof simulationProxyInputSchema>;
export type SimulationPreparedCode = z.infer<
  typeof simulationPreparedCodeSchema
>;
export type SimulationProbeAssignment = z.infer<
  typeof simulationProbeAssignmentSchema
>;
export type SimulationProbeHeartbeat = z.infer<
  typeof simulationProbeHeartbeatSchema
>;
export type SimulationProbeOutput = z.infer<typeof simulationProbeOutputSchema>;
export type SimulationProbeReport = z.infer<typeof simulationProbeReportSchema>;
export type SimulationProbeReportResponse = z.infer<
  typeof simulationProbeReportResponseSchema
>;
export type SimulationPreparationAssignment = z.infer<
  typeof simulationPreparationAssignmentSchema
>;
export type SimulationPreparationResolved = z.infer<
  typeof simulationPreparationResolvedSchema
>;
export type SimulationPreparationResolvedResponse = z.infer<
  typeof simulationPreparationResolvedResponseSchema
>;
export type SimulationPreparationHeartbeat = z.infer<
  typeof simulationPreparationHeartbeatSchema
>;
export type SimulationPreparationReport = z.infer<
  typeof simulationPreparationReportSchema
>;
export type SimulationPreparationReportResponse = z.infer<
  typeof simulationPreparationReportResponseSchema
>;
export type SimulationUsageReport = z.infer<typeof simulationUsageReportSchema>;
export type SimulationUsageReportResponse = z.infer<
  typeof simulationUsageReportResponseSchema
>;
export type SimulationProviderRefusalReason = z.infer<
  typeof simulationProviderRefusalReasonSchema
>;
export type SimulationProviderRefusal = z.infer<
  typeof simulationProviderRefusalSchema
>;
export type SimulationProviderRefusalResponse = z.infer<
  typeof simulationProviderRefusalResponseSchema
>;
