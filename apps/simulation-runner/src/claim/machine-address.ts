import { isIPv4 } from 'node:net';

/**
 * The public address of the machine this runner is on, read once when the
 * process starts. A machine keeps one public address for as long as it runs,
 * and a stop and start replaces the process too. Every claim carries it, so
 * run truth can check that a captured request came from this machine.
 *
 * Off EC2 or on a host without a public address, this returns `null` with
 * a warning. The Batch process rejects that result at startup. The join
 * still supports records from other processes without a public address. Any other answer
 * means something is wrong with this machine, so it stops the process.
 */

const METADATA_SERVICE = 'http://169.254.169.254';
const METADATA_TIMEOUT_MS = 2_000;
const TOKEN_LIFETIME_SECONDS = '60';

/** The metadata service answered, and not as it documents. */
export class MachineAddressError extends Error {
  override readonly name = 'MachineAddressError';
}

export interface MachineAddressDependencies {
  /** Said once for a machine whose address cannot be known. */
  readonly warn: (message: string, error?: unknown) => void;
  /** Injected so a test drives every answer without a metadata service. */
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * No connection could be made: fetch's timeout, or the TypeError it rejects
 * with when connecting failed, whose cause is the socket's own error. Its
 * other TypeErrors mean something did answer, or that this code is wrong.
 */
function couldNotConnect(error: unknown): boolean {
  if (error instanceof DOMException) return error.name === 'TimeoutError';
  return (
    error instanceof TypeError &&
    error.cause instanceof Error &&
    'syscall' in error.cause &&
    error.cause.syscall === 'connect'
  );
}

async function ask(
  deps: MachineAddressDependencies,
  path: string,
  init: RequestInit,
): Promise<Response | null> {
  try {
    return await (deps.fetch ?? globalThis.fetch)(
      new URL(path, METADATA_SERVICE),
      {
        ...init,
        // A redirect is an answer to report, and following one could read
        // another server's address as this machine's.
        redirect: 'manual',
        signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
      },
    );
  } catch (error) {
    if (couldNotConnect(error)) {
      deps.warn(
        "The instance metadata service did not answer, so this machine's public address is unknown.",
        error,
      );
      return null;
    }
    throw error;
  }
}

export async function readMachineAddress(
  deps: MachineAddressDependencies,
): Promise<string | null> {
  const token = await ask(deps, '/latest/api/token', {
    method: 'PUT',
    headers: { 'x-aws-ec2-metadata-token-ttl-seconds': TOKEN_LIFETIME_SECONDS },
  });
  if (token === null) return null;
  if (token.status !== 200) {
    throw new MachineAddressError(
      `The instance metadata service answered ${String(token.status)} when asked for a session token.`,
    );
  }

  const answer = await ask(deps, '/latest/meta-data/public-ipv4', {
    headers: { 'x-aws-ec2-metadata-token': await token.text() },
  });
  if (answer === null) return null;
  if (answer.status === 404) {
    deps.warn("This machine has no public address, so it can't be recorded.");
    return null;
  }
  if (answer.status !== 200) {
    throw new MachineAddressError(
      `The instance metadata service answered ${String(answer.status)} when asked for the public address.`,
    );
  }

  const address = (await answer.text()).trim();
  if (!isIPv4(address)) {
    throw new MachineAddressError(
      'The instance metadata service answered with something that is not an IPv4 address.',
    );
  }
  return address;
}
