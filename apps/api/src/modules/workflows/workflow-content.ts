import {
  keyPlacement,
  type BrandVaultSnapshot,
  type SimulationSurface,
  type SnapshotSurface,
  type WorkflowContentV1,
  type WorkflowProductStart,
  type WorkflowSignalV1,
  type WorkflowStepMatch,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';

import type { WorkflowDraft } from '../../prompts/setup-generation/workflows.js';
import { shellWords } from '../simulations/journey-stages.js';
import { mcpServerName } from '../simulations/mcp-server-name.js';
import {
  documentedMatches,
  documentedSurfaces,
  holdsExampleValue,
  type DocumentedStep,
} from './documented-step-content.js';

/**
 * Turns the model's draft into the content document. The model names
 * vault facts by id; every match and signal is built here from those facts'
 * values, so nothing in the document comes from the model's memory:
 *
 * - each step fact becomes one alternative per surface it is on: an API
 *   operation a `request`, a CLI command one `command` per binary, an MCP
 *   tool an `mcp_call`, a web app's page a `browser` and its own request a
 *   `request`; a surface's own fact (a package, a binary, an MCP server, an
 *   API host) is "any touch" of that surface;
 * - each result gets a `state_read` from its read-back operation when the
 *   vault has one whose response says when an item was created, then a
 *   `request` from its confirming operation, then a `repo` signal where the
 *   job leaves a file, then a `command` for a CLI operation;
 * - a product whose requests are signed gets no seed and no state read.
 *
 * A fact the snapshot doesn't have contributes nothing; the validator
 * refuses the draft for it.
 */

type FactHolder =
  | { readonly kind: 'surface'; readonly surface: SnapshotSurface }
  | { readonly kind: 'entity' };

export interface SnapshotFact {
  readonly id: string;
  readonly status: 'accepted' | 'proposed';
  readonly attribute: string;
  readonly value: unknown;
  readonly link: { readonly kind: string; readonly key: string } | undefined;
  readonly holder: FactHolder;
}

/** Every fact in a snapshot, by id, with the surface it sits on. */
export function indexSnapshotFacts(
  snapshot: BrandVaultSnapshot,
): ReadonlyMap<string, SnapshotFact> {
  const index = new Map<string, SnapshotFact>();
  const add = (facts: Record<string, unknown>, holder: FactHolder) => {
    for (const [attribute, values] of Object.entries(facts)) {
      for (const fact of (values ?? []) as {
        id: string;
        status: 'accepted' | 'proposed';
        value: unknown;
        entity?: { kind: string; key: string };
      }[]) {
        index.set(fact.id, {
          id: fact.id,
          status: fact.status,
          attribute,
          value: fact.value,
          link: fact.entity,
          holder,
        });
      }
    }
  };
  const owners = [snapshot.company, ...snapshot.products];
  for (const owner of owners) {
    add(owner.facts, { kind: 'entity' });
    for (const surface of owner.surfaces)
      add(surface.facts, { kind: 'surface', surface });
    for (const entity of [
      ...owner.capabilities,
      ...owner.plans,
      ...owner.access_paths,
      ...owner.markers,
      ...owner.claims,
    ])
      add(entity.facts, { kind: 'entity' });
  }
  for (const competitor of snapshot.competitors) {
    add(competitor.facts, { kind: 'entity' });
    for (const surface of competitor.surfaces)
      add(surface.facts, { kind: 'surface', surface });
  }
  return index;
}

/** The surface entity a link names, wherever it sits in the tree. */
export function findSurface(
  snapshot: BrandVaultSnapshot,
  link: { readonly kind: string; readonly key: string },
): SnapshotSurface | undefined {
  return [snapshot.company, ...snapshot.products, ...snapshot.competitors]
    .flatMap((owner) => owner.surfaces)
    .find(({ kind, key }) => kind === link.kind && key === link.key);
}

/** An operation fact resolved to the surface it is on. */
interface Operation {
  readonly factId: string;
  readonly surface: SnapshotSurface;
  readonly value:
    { op: string } | { page: string; action: string; request: string };
}

function operationOf(
  snapshot: BrandVaultSnapshot,
  fact: SnapshotFact | undefined,
): Operation | undefined {
  if (fact?.attribute !== 'operation' || fact.link === undefined)
    return undefined;
  const surface = findSurface(snapshot, fact.link);
  if (surface === undefined) return undefined;
  return {
    factId: fact.id,
    surface,
    value: fact.value as Operation['value'],
  };
}

/** A value read from a surface's fact, with the fact it came from. */
interface Sourced<Value> {
  readonly value: Value;
  readonly factId: string;
}

function hostsOf(surface: SnapshotSurface): Sourced<string>[] {
  const hosts = (surface.facts.host ?? []).map(({ id, value }) => ({
    value: value.host,
    factId: id,
  }));
  if (hosts.length > 0) return uniqueBy(hosts, ({ value }) => value);
  return uniqueBy(
    (surface.facts.base_url ?? []).flatMap(({ id, value }) => {
      const host = URL.canParse(value.url) ? hostOf(value.url) : null;
      return host === null ? [] : [{ value: host, factId: id }];
    }),
    ({ value }) => value,
  );
}

function binariesOf(surface: SnapshotSurface): Sourced<string>[] {
  return uniqueBy(
    (surface.facts.binary ?? []).map(({ id, value }) => ({
      value: value.name,
      factId: id,
    })),
    ({ value }) => value,
  );
}

/**
 * The name an agent's MCP call carries for the server (`mcpServerName`),
 * with the `server_name` fact it came from when the vault has one; a server
 * with none is named by its host. Undefined when nothing names it.
 */
function serverOf(
  surface: SnapshotSurface,
): { readonly value: string; readonly factIds: string[] } | undefined {
  const value = mcpServerName(surface);
  if (value === '') return undefined;
  const [name] = surface.facts.server_name ?? [];
  return { value, factIds: name === undefined ? [] : [name.id] };
}

/** Whether a surface's requests are signed, with the facts that say so. */
function signedOf(surface: SnapshotSurface): {
  signed: boolean;
  from: string[];
} {
  return {
    signed: keyPlacement(surface) === 'environment',
    from: (surface.facts.auth_scheme ?? []).map(({ id }) => id),
  };
}

/** "POST /v1/payouts" → method and path. */
function methodAndPath(
  op: string,
): { method: string; path: string } | undefined {
  const match = /^([A-Za-z]+)\s+(\S+)$/.exec(op.trim());
  if (match === null) return undefined;
  const [, method, path] = match;
  if (method === undefined || path === undefined) return undefined;
  return { method: method.toUpperCase(), path };
}

/**
 * "ledgerline payouts create" → ["payouts", "create"]: the words after
 * whichever of the CLI's binaries the documented command starts with, so
 * `ll` gets the same arguments as `ledgerline`.
 */
function argsAfter(binaries: readonly Sourced<string>[], op: string): string[] {
  const words = shellWords(op.trim());
  return binaries.some(({ value }) => value === words[0])
    ? words.slice(1)
    : words;
}

interface Built {
  readonly surface: SimulationSurface;
  readonly match: WorkflowStepMatch;
  /** The facts the match was read from. */
  readonly from: readonly string[];
}

function alternativesOfOperation(operation: Operation): Built[] {
  const { surface, value, factId } = operation;
  if ('page' in value) {
    const request = methodAndPath(value.request);
    return hostsOf(surface).flatMap((host): Built[] => [
      {
        surface: 'web_app',
        match: {
          kind: 'browser',
          host: host.value,
          path: value.page,
          action: value.action,
        },
        from: [factId, host.factId],
      },
      ...(request === undefined
        ? []
        : [
            {
              surface: 'web_app' as const,
              match: {
                kind: 'request' as const,
                host: host.value,
                ...request,
              },
              from: [factId, host.factId],
            },
          ]),
    ]);
  }
  switch (surface.kind) {
    case 'api': {
      const request = methodAndPath(value.op);
      if (request === undefined) return [];
      return hostsOf(surface).map((host) => ({
        surface: 'api',
        match: { kind: 'request', host: host.value, ...request },
        from: [factId, host.factId],
      }));
    }
    case 'cli': {
      const binaries = binariesOf(surface);
      return binaries.map((binary) => ({
        surface: 'cli',
        match: {
          kind: 'command',
          binary: binary.value,
          args: argsAfter(binaries, value.op),
        },
        from: [factId, ...binaries.map((each) => each.factId)],
      }));
    }
    case 'mcp_server': {
      const server = serverOf(surface);
      if (server === undefined) return [];
      return [
        {
          surface: 'mcp_server',
          match: { kind: 'mcp_call', server: server.value, tool: value.op },
          from: [factId, ...server.factIds],
        },
      ];
    }
    case 'sdk':
      return packagesOf(surface).map((built) => ({
        ...built,
        from: [factId, ...built.from],
      }));
    case 'sign_up':
    case 'docs':
    case 'website':
    case 'web_app':
    case 'platform_app':
    case 'agent_skill':
    case 'extension':
      // A web app's operation is a page and a request (above); the rest
      // carry no operation a step can match.
      return [];
  }
}

function packagesOf(surface: SnapshotSurface): Built[] {
  return (surface.facts.registry_package ?? []).map(({ id, value }) => ({
    surface: surface.kind,
    match: {
      kind: 'package_install',
      registry: value.registry,
      package: value.package,
    },
    from: [id],
  }));
}

/**
 * A surface's own fact as another way into a step: any touch of that surface.
 * Only ever beside a step's operation or documented step: the validator
 * refuses a step that cites a surface alone (2026-11-16).
 */
function alternativesOfSurfaceFact(
  fact: SnapshotFact,
  surface: SnapshotSurface,
): Built[] {
  switch (fact.attribute) {
    case 'registry_package': {
      const value = fact.value as { registry: string; package: string };
      return [
        {
          surface: surface.kind,
          match: {
            kind: 'package_install',
            registry: value.registry,
            package: value.package,
          },
          from: [fact.id],
        },
      ];
    }
    case 'binary':
      return [
        {
          surface: 'cli',
          match: {
            kind: 'command',
            binary: (fact.value as { name: string }).name,
            args: [],
          },
          from: [fact.id],
        },
      ];
    case 'server_name':
    case 'transport': {
      const server = serverOf(surface);
      if (server === undefined) return [];
      return [
        {
          surface: 'mcp_server',
          match: { kind: 'mcp_call', server: server.value, tool: '*' },
          from: [fact.id, ...server.factIds],
        },
      ];
    }
    case 'host': {
      if (surface.kind !== 'api' && surface.kind !== 'web_app') return [];
      const host = (fact.value as { host: string }).host;
      return [
        {
          surface: surface.kind,
          match: { kind: 'request', method: '*', host, path: '/*' },
          from: [fact.id],
        },
      ];
    }
    // A base URL names the host when the vault lists no host fact, as for
    // operations (hostsOf): Mailer's API surface has only a base URL (P1).
    case 'base_url': {
      if (surface.kind !== 'api' && surface.kind !== 'web_app') return [];
      const url = (fact.value as { url: string }).url;
      const host = URL.canParse(url) ? hostOf(url) : null;
      if (host === null) return [];
      return [
        {
          surface: surface.kind,
          match: {
            kind: 'request',
            method: '*',
            host,
            path: '/*',
          },
          from: [fact.id],
        },
      ];
    }
    default:
      return [];
  }
}

/**
 * The matches one of a step's facts gives; none for a fact that names no way
 * in. `overlay` is the draft's starting files by path, which a documented
 * config edit's check is read against.
 */
export function alternativesOf(
  snapshot: BrandVaultSnapshot,
  fact: SnapshotFact | undefined,
  overlay?: ReadonlyMap<string, string>,
): Built[] {
  if (fact === undefined) return [];
  if (fact.attribute === 'documented_step')
    return documentedMatches(
      snapshot,
      { id: fact.id, value: fact.value as DocumentedStep },
      overlay,
    ).map((built) => ({ ...built, from: [fact.id, ...built.from] }));
  const operation = operationOf(snapshot, fact);
  if (operation !== undefined) return alternativesOfOperation(operation);
  if (fact.holder.kind === 'surface')
    return alternativesOfSurfaceFact(fact, fact.holder.surface);
  return [];
}

type SignalBody = WorkflowSignalV1 extends infer S
  ? S extends WorkflowSignalV1
    ? Omit<S, 'key'>
    : never
  : never;

interface BuiltSignal {
  readonly body: SignalBody;
  readonly from: readonly string[];
}

/**
 * A state read from a read-back operation: an item created after the run
 * started exists in the list its success response returns. Read from the
 * matching `api_operation` fact's response schema; none when the vault has no
 * such response, it doesn't say when an item was created, or the surface's
 * requests are signed (nothing in the runtime signs a state read).
 */
/** A read-back operation's request, host and described response, when the API documents it. */
function describedReadOf(operation: Operation | undefined) {
  if (operation === undefined || operation.surface.kind !== 'api')
    return undefined;
  if (!('op' in operation.value)) return undefined;
  const request = methodAndPath(operation.value.op);
  const [host] = hostsOf(operation.surface);
  if (request === undefined || host === undefined) return undefined;
  const described = (operation.surface.facts.api_operation ?? []).find(
    ({ value }) =>
      value.method.toUpperCase() === request.method &&
      value.path === request.path,
  );
  if (described === undefined) return undefined;
  return { request, host, described };
}

/**
 * The `api_operation` fact a seed names: the one the API's description gives
 * for the capability operation's method and path. The runtime renders a seed
 * from it at claim, so a seed whose operation the description doesn't list
 * cannot run.
 */
export function seedOperationOf(
  snapshot: BrandVaultSnapshot,
  fact: SnapshotFact | undefined,
): string | undefined {
  return describedReadOf(operationOf(snapshot, fact))?.described.id;
}

function stateReadOf(
  operation: Operation | undefined,
): BuiltSignal | undefined {
  if (operation === undefined) return undefined;
  if (signedOf(operation.surface).signed) return undefined;
  const read = describedReadOf(operation);
  if (read === undefined) return undefined;
  const { request, host, described } = read;
  const list = createdListOf(described.value.responses);
  if (list === undefined) return undefined;
  return {
    body: {
      kind: 'state_read',
      request: { method: request.method, host: host.value, path: request.path },
      assertions: [
        {
          op: 'exists',
          path: list.path,
          where: { field: list.createdField, createdAfterRunStart: true },
        },
      ],
    },
    from: [
      operation.factId,
      host.factId,
      described.id,
      ...signedOf(operation.surface).from,
    ],
  };
}

type JsonSchema = Readonly<Record<string, unknown>>;

const CREATED_FIELD =
  /^(created_at|created|createdAt|created_on|creation_date)$/;

/** The list of items in a success response, and its field saying when one was created. */
export function createdListOf(
  responses: Readonly<Record<string, unknown>>,
): { path: string; createdField: string } | undefined {
  const success = Object.entries(responses).find(([status]) =>
    /^2\d\d$/.test(status),
  );
  if (
    success === undefined ||
    typeof success[1] !== 'object' ||
    success[1] === null
  )
    return undefined;
  const root = success[1] as JsonSchema;
  const defs = (root.$defs ?? {}) as Record<string, JsonSchema>;
  const resolve = (schema: unknown): JsonSchema | undefined => {
    if (typeof schema !== 'object' || schema === null) return undefined;
    const ref = (schema as JsonSchema).$ref;
    if (typeof ref === 'string' && ref.startsWith('#/$defs/'))
      return defs[ref.slice('#/$defs/'.length)];
    return schema as JsonSchema;
  };
  const createdFieldOf = (items: unknown): string | undefined => {
    const properties = resolve(items)?.properties;
    if (typeof properties !== 'object' || properties === null) return undefined;
    return Object.keys(properties).find((name) => CREATED_FIELD.test(name));
  };

  const top = resolve(root);
  if (top === undefined) return undefined;
  if (top.type === 'array') {
    const field = createdFieldOf(top.items);
    return field === undefined
      ? undefined
      : { path: '[]', createdField: field };
  }
  const properties = top.properties;
  if (typeof properties !== 'object' || properties === null) return undefined;
  for (const [name, property] of Object.entries(
    properties as Record<string, unknown>,
  )) {
    const resolved = resolve(property);
    if (resolved?.type !== 'array') continue;
    const field = createdFieldOf(resolved.items);
    if (field !== undefined) return { path: `${name}[]`, createdField: field };
  }
  return undefined;
}

/**
 * The signals a documented step gives (decision F, 2026-11-08): the docs' own
 * check first, when the page states one, then what its kind leaves in the
 * record: a 2xx request for an API or SDK call, the command's exit code, the
 * file holding the docs' line for a config edit. A UI action leaves no
 * signal of its own.
 */
function documentedSignalsOf(
  snapshot: BrandVaultSnapshot,
  fact: SnapshotFact | undefined,
  stepKey: string,
  overlay: ReadonlyMap<string, string>,
): BuiltSignal[] {
  if (fact?.attribute !== 'documented_step') return [];
  const step = fact.value as DocumentedStep;
  // The docs' example response is the page's own: an id or value in it is
  // never what the next run gets back, so such a check is left out.
  const check: BuiltSignal[] =
    step.check === undefined || holdsExampleValue(step.check.expected)
      ? []
      : [
          {
            body: { kind: 'output', step: stepKey, text: step.check.expected },
            from: [fact.id],
          },
        ];
  const left = documentedMatches(
    snapshot,
    { id: fact.id, value: step },
    overlay,
  ).flatMap(({ match, from }): BuiltSignal[] => {
    switch (match.kind) {
      case 'request':
        return [
          {
            body: {
              kind: 'request',
              method: match.method,
              host: match.host,
              path: match.path,
              status: '2xx',
            },
            from: [fact.id, ...from],
          },
        ];
      case 'command':
        return [
          {
            body: { kind: 'command', binary: match.binary, args: match.args },
            from: [fact.id, ...from],
          },
        ];
      case 'repo':
        return [
          {
            body: { kind: 'repo', file: match.file, check: match.check },
            from: [fact.id, ...from],
          },
        ];
      case 'package_install':
      case 'mcp_call':
      case 'browser':
        return [];
    }
  });
  return [...check, ...left];
}

/** The signals a confirming operation gives: a 2xx request, or a CLI command's exit code. */
function confirmingSignalsOf(operation: Operation | undefined): BuiltSignal[] {
  if (operation === undefined) return [];
  const { surface, value, factId } = operation;
  const requestSignals = (request: string): BuiltSignal[] => {
    const parsed = methodAndPath(request);
    if (parsed === undefined) return [];
    return hostsOf(surface).map((host) => ({
      body: { kind: 'request', host: host.value, ...parsed, status: '2xx' },
      from: [factId, host.factId],
    }));
  };
  if ('page' in value) return requestSignals(value.request);
  if (surface.kind === 'api') return requestSignals(value.op);
  if (surface.kind === 'cli') {
    const binaries = binariesOf(surface);
    return binaries.map((binary) => ({
      body: {
        kind: 'command',
        binary: binary.value,
        args: argsAfter(binaries, value.op),
      },
      from: [factId, ...binaries.map((each) => each.factId)],
    }));
  }
  return [];
}

const TRUST: Record<WorkflowSignalV1['kind'], number> = {
  state_read: 1,
  output: 2,
  request: 2,
  repo: 3,
  command: 3,
  judge: 4,
};

export interface BuiltContent {
  readonly content: WorkflowContentV1;
  readonly productStart: WorkflowProductStart;
  readonly browserSetup: 'playwright_mcp' | null;
}

export function buildWorkflowContent(
  snapshot: BrandVaultSnapshot,
  draft: WorkflowDraft,
): BuiltContent {
  const facts = indexSnapshotFacts(snapshot);
  const overlay = overlayOf(draft);

  const results = draft.results.map((result, index) => {
    const key = `r${index + 1}`;
    const readBackOperation =
      result.readBack === null
        ? undefined
        : operationOf(snapshot, facts.get(result.readBack));
    const readBack = stateReadOf(readBackOperation);
    const documentedRead = describedReadOf(readBackOperation);
    const built: BuiltSignal[] = [
      ...(readBack === undefined ? [] : [readBack]),
      ...confirmingSignalsOf(
        operationOf(snapshot, facts.get(result.confirmedBy)),
      ),
      ...documentedSignalsOf(
        snapshot,
        facts.get(result.confirmedBy),
        `s${String(result.confirmsStep)}`,
        overlay,
      ),
      ...(result.repoFile === null
        ? []
        : [
            {
              body: {
                kind: 'repo' as const,
                file: result.repoFile.file,
                check: result.repoFile.check,
              },
              from: [],
            },
          ]),
    ];
    const signals = [...built]
      .sort((a, b) => TRUST[a.body.kind] - TRUST[b.body.kind])
      .map(({ body }, position) => ({
        ...body,
        key: `${key}${letter(position)}`,
      }));
    return {
      result: {
        key,
        title: result.title,
        confirms: `s${result.confirmsStep}`,
        signals,
      },
      confirmsStep: result.confirmsStep,
      from: [
        result.confirmedBy,
        ...(result.readBack === null ? [] : [result.readBack]),
        ...built.flatMap(({ from }) => from),
        // Whether the read-back surface signs its requests, and whether its
        // documented response says when an item was created, decide whether
        // the state read is there at all, so both are cited either way.
        ...(readBackOperation === undefined
          ? []
          : signedOf(readBackOperation.surface).from),
        ...(documentedRead === undefined
          ? []
          : [documentedRead.host.factId, documentedRead.described.id]),
      ],
    };
  });

  // A seed runs with the test key before the agent starts; nothing in the
  // runtime signs a setup request, so a seed on a signed surface is dropped.
  // Whether each seed's surface signs decides that, so its auth facts are
  // cited on the first step, the one the seeds set up, kept or dropped.
  const seeds = draft.seeds.map((each) => ({
    each,
    operation: operationOf(snapshot, facts.get(each.operation)),
    described: seedOperationOf(snapshot, facts.get(each.operation)),
  }));
  const seedAuth = seeds.flatMap(({ operation, described }) =>
    operation === undefined
      ? []
      : [
          operation.factId,
          ...signedOf(operation.surface).from,
          ...(described === undefined ? [] : [described]),
        ],
  );

  // The facts the start is chosen from are cited on the first step too, so
  // a sign-in or auth change outdates the version (N-2, 2026-11-05).
  const start = startOf(snapshot, draft, facts);

  const steps = draft.steps.map((step, index) => {
    const key = `s${index + 1}`;
    const built = step.facts.flatMap((id) =>
      alternativesOf(snapshot, facts.get(id), overlay),
    );
    // A host-wide request (`*` on `/*`, from a cited host or base URL) is
    // any touch of the surface: next to a request the step names, it would
    // let any call read as this step, so it is dropped there.
    const named = built.filter(
      ({ match }) => match.kind === 'request' && match.path !== '/*',
    );
    const alternatives = uniqueBy(
      built.filter(
        ({ surface, match }) =>
          !(
            match.kind === 'request' &&
            match.path === '/*' &&
            named.some((each) => each.surface === surface)
          ),
      ),
      ({ surface, match }) => JSON.stringify({ surface, match }),
    ).map((alternative, position) => ({
      key: `${key}${letter(position)}`,
      surface: alternative.surface,
      match: alternative.match,
    }));
    // A step cites every fact its matches were read from, and every fact the
    // results that confirm it were built from, so a change to any of them
    // outdates the version.
    const cites = unique([
      ...step.facts,
      ...built.flatMap(({ from }) => from),
      ...results
        .filter(({ confirmsStep }) => confirmsStep === index + 1)
        .flatMap(({ from }) => from),
      ...(index === 0 ? [...seedAuth, ...start.from] : []),
    ]);
    return { key, title: step.title, cites, alternatives };
  });

  const seed = seeds
    .flatMap(({ each, operation, described }) =>
      operation !== undefined &&
      described !== undefined &&
      !signedOf(operation.surface).signed
        ? [{ each, described }]
        : [],
    )
    .map(({ each, described }, index) => ({
      key: `seed${index + 1}`,
      operation: described,
      ...seedBodyOf(each.bodyJson),
    }));

  const browser = steps.some((step) =>
    step.alternatives.some(
      (alternative) => alternative.match.kind === 'browser',
    ),
  );

  // Documented steps only a person can do: named for the known-good ask,
  // never steps (decision F, 2026-11-08).
  const personFirst = draft.personFirst.flatMap((id) => {
    const fact = facts.get(id);
    if (fact?.attribute !== 'documented_step') return [];
    return [{ title: (fact.value as DocumentedStep).action, cites: [id] }];
  });

  return {
    content: {
      schemaVersion: 1,
      steps,
      results: results.map(({ result }) => result),
      claimKeys: [],
      seed,
      ...(personFirst.length === 0 ? {} : { personFirst }),
    },
    productStart: seed.length > 0 ? 'seeded' : start.start,
    browserSetup: browser ? 'playwright_mcp' : null,
  };
}

/**
 * How the agent gets in, by code from the surfaces the steps sit on:
 * a surface that takes a key or an account (an API with an auth scheme, or a
 * sign-in that isn't "none") means the test account; else a sign-up surface
 * means signing up; else nothing. `from` is every auth scheme and sign-in
 * fact of those surfaces, the facts the choice was read from.
 */
function startOf(
  snapshot: BrandVaultSnapshot,
  draft: WorkflowDraft,
  facts: ReadonlyMap<string, SnapshotFact>,
): {
  readonly start: Exclude<WorkflowProductStart, 'seeded'>;
  readonly from: readonly string[];
} {
  // Each surface with the facts that put it here besides the step's own:
  // a documented step's host, binary or package.
  const picked = draft.steps.flatMap((step) =>
    step.facts.flatMap((id) => {
      const fact = facts.get(id);
      if (fact === undefined) return [];
      if (fact.attribute === 'documented_step')
        return documentedSurfaces(snapshot, {
          id: fact.id,
          value: fact.value as DocumentedStep,
        });
      const operation = operationOf(snapshot, fact);
      if (operation !== undefined)
        return [{ surface: operation.surface, from: [] }];
      return fact.holder.kind === 'surface'
        ? [{ surface: fact.holder.surface, from: [] }]
        : [];
    }),
  );
  const surfaces = picked.map(({ surface }) => surface);
  const takesKey = surfaces.some(
    (surface) =>
      (surface.kind === 'api' &&
        (surface.facts.auth_scheme ?? []).length > 0) ||
      (surface.facts.sign_in ?? []).some(
        ({ value }) => value.method !== 'none',
      ),
  );
  const from = [
    ...picked.flatMap(({ from: used }) => used),
    ...surfaces.flatMap((surface) => [
      ...(surface.facts.auth_scheme ?? []).map(({ id }) => id),
      ...(surface.facts.sign_in ?? []).map(({ id }) => id),
    ]),
  ];
  if (takesKey) return { start: 'test_account', from };
  if (surfaces.some((surface) => surface.kind === 'sign_up'))
    return { start: 'sign_up', from };
  return { start: 'none', from };
}

/** The draft's starting files by path. */
export function overlayOf(draft: WorkflowDraft): ReadonlyMap<string, string> {
  return new Map(
    draft.overlayFiles.map(({ path, content }) => [path, content]),
  );
}

type SeedBody = WorkflowContentV1['seed'][number]['body'];

/**
 * A drafted seed's body, from the JSON text the model wrote; a body that
 * isn't JSON is left out here and refused by the validator.
 */
export function readSeedBody(
  text: string,
):
  | { readonly kind: 'json'; readonly body: SeedBody }
  | { readonly kind: 'invalid' } {
  try {
    return { kind: 'json', body: JSON.parse(text) as SeedBody };
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return { kind: 'invalid' };
    throw error;
  }
}

function seedBodyOf(text: string | null): { body?: SeedBody } {
  if (text === null) return {};
  const read = readSeedBody(text);
  return read.kind === 'json' ? { body: read.body } : {};
}

function letter(position: number): string {
  return String.fromCharCode('a'.charCodeAt(0) + position);
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function uniqueBy<T>(values: readonly T[], keyOf: (value: T) => string): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = keyOf(value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
