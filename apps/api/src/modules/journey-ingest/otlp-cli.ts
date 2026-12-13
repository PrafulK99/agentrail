import {
  CLI_SESSION_PREFIX,
  cliSchema,
  type CliFacts,
  type IngestEvent,
} from '@agentrail/capture-schema';
import { z } from 'zod';

import { ValidationError } from '../../errors/index.js';
import type { TelemetryResource } from './otlp-schema.js';

/**
 * The span attributes a server SDK sets on a request a customer's CLI made
 * to its own API, from the CLI's `x-agentrail-cli` header, as
 * `agentrail/apps/api/sdk-contract.json` names them (`otlp.cliAttributes`). The SDK
 * reads the header with `agentrail-core`'s `readCliHeader` (or its Go and
 * Python twins) and sends nothing for a header that does not read.
 */
export const CLI_ATTRIBUTES = {
  name: 'agentrail.cli.name',
  version: 'agentrail.cli.version',
  command: 'agentrail.cli.command',
  run: 'agentrail.cli.run_id',
  sequence: 'agentrail.cli.sequence',
  mode: 'agentrail.cli.mode',
  /** The keyed hash (the resource's hash key) of the header's session, never the session itself. */
  sessionHash: 'agentrail.cli.session.id_hash',
  sessionFrom: 'agentrail.cli.session.source',
  agent: 'agentrail.cli.agent.name',
  agentVersion: 'agentrail.cli.agent.version',
  /** The names of the variables the CLI detected its agent by, comma-joined. */
  evidence: 'agentrail.cli.agent.evidence',
  sdkVersion: 'agentrail.cli.sdk.version',
} as const;

type Attributes = ReadonlyMap<string, string | boolean | number>;

const hashSchema = z.string().regex(/^[0-9a-f]{32}$/u);
const SESSION_DAY_MS = 24 * 60 * 60 * 1000;

function text(attributes: Attributes, key: string): string | null {
  const value = attributes.get(key);
  return typeof value === 'string' ? value : null;
}

/**
 * What the span says the CLI said of itself, or null for a request no CLI
 * SDK made. These are a remote CLI's own words, so facts outside what an
 * event holds are not taken, and the event names `cli` in its redactions
 * (`notTaken`): refused, they would refuse every event the export carries.
 */
export function cliFactsOf(attributes: Attributes): {
  readonly cli: CliFacts | null;
  readonly notTaken: readonly string[];
} {
  const name = text(attributes, CLI_ATTRIBUTES.name);
  if (name === null) return { cli: null, notTaken: [] };
  const evidence = text(attributes, CLI_ATTRIBUTES.evidence);
  const read = cliSchema.safeParse({
    name,
    version: text(attributes, CLI_ATTRIBUTES.version),
    command: text(attributes, CLI_ATTRIBUTES.command),
    run: text(attributes, CLI_ATTRIBUTES.run),
    sequence: attributes.get(CLI_ATTRIBUTES.sequence),
    mode: text(attributes, CLI_ATTRIBUTES.mode),
    sessionFrom: text(attributes, CLI_ATTRIBUTES.sessionFrom),
    agent: text(attributes, CLI_ATTRIBUTES.agent),
    agentVersion: text(attributes, CLI_ATTRIBUTES.agentVersion),
    evidence: evidence === null || evidence === '' ? [] : evidence.split(','),
    sdkVersion: text(attributes, CLI_ATTRIBUTES.sdkVersion),
  });
  return read.success
    ? { cli: read.data, notTaken: [] }
    : { cli: null, notTaken: ['cli'] };
}

/**
 * The step's CLI session: the keyed hash of the session the CLI named and
 * the UTC day the span started, named apart from every other session id
 * (`cli:<hash>:<day>`), as an MCP session's is. None where the span names no
 * CLI whose facts were taken; a hash that is no keyed hash is not taken, and
 * named in `notTaken`. A hash needs the key it was taken with, as a
 * principal's does.
 */
export function cliSessionOf(
  attributes: Attributes,
  cli: CliFacts | null,
  resource: TelemetryResource,
  start: number,
): {
  readonly session: IngestEvent['session'];
  readonly notTaken: readonly string[];
} {
  const value = attributes.get(CLI_ATTRIBUTES.sessionHash);
  if (cli === null || value === undefined)
    return { session: null, notTaken: [] };
  const hash = hashSchema.safeParse(value);
  if (!hash.success) return { session: null, notTaken: ['cli.session'] };
  if (resource.hashKeyId === null)
    throw new ValidationError(
      'A hashed CLI session requires a resource hash key ID. Configure agentrail.hash_key_id.',
    );
  const day = String(Math.floor(start / SESSION_DAY_MS));
  return {
    session: {
      id: `${CLI_SESSION_PREFIX}${hash.data}:${day}`,
      previousId: null,
    },
    notTaken: [],
  };
}
