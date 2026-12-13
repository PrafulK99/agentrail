import { isIP } from 'node:net';
import { checkServerIdentity, connect as connectTls } from 'node:tls';

import { classifyIpAddress } from '@agentrail/contracts';
import { Agent, buildConnector } from 'undici';
import {
  Client,
  SdkHttpError,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';

import {
  AddressLookupUnavailableError,
  type AddressResolver,
} from '../../ports/address-resolver.js';
import {
  PrCheckPageRefusedError,
  PrCheckWebError,
  type McpTool,
  type PrCheckWeb,
} from '../../ports/pr-check-web.js';

/** How the MCP client names itself to a server it lists the tools of. */
const MCP_CLIENT = { name: 'agentrail-pr-check', version: '1' };

/**
 * Plain HTTP to pkg.pr.new, npm's registry and docs hosts, for PR checks.
 * Never retried here: retries belong to the Inngest step that asks.
 */
const REGISTRY_URL = 'https://registry.npmjs.org';

function retriableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** The statuses that send a page elsewhere, with a Location (the Fetch standard's redirect statuses). */
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Anything not an IP address without a zone is blocked; the ranges are the shared policy's. */
function blocked(address: string): boolean {
  return (
    isIP(address) === 0 ||
    address.includes('%') ||
    classifyIpAddress(address) === 'blocked'
  );
}

export function createPrCheckWeb(config: {
  readonly requestTimeoutMs: number;
  /** Where a docs page's host name leads, so a private address is never read. */
  readonly addresses: AddressResolver;
  /** Whether an address may not be reached. The shared policy unless a test says. */
  readonly blocked?: (address: string) => boolean;
}): PrCheckWeb & {
  fetchPublic: typeof fetch;
  certificateExpiry(url: URL, signal: AbortSignal): Promise<Date>;
} {
  const refuse = config.blocked ?? blocked;
  /**
   * Every address a host leads to, refused unless all are public by the
   * shared destination policy, as the readiness collector and the connector
   * inspection refuse them; a literal address is classified as it is. The
   * first is the one connected to.
   */
  async function publicAddress(
    doing: string,
    hostname: string,
  ): Promise<string> {
    const host = hostname.replace(/^\[|\]$/gu, '');
    let addresses: readonly string[];
    try {
      addresses =
        isIP(host) === 0 ? await config.addresses.addressesOf(host) : [host];
    } catch (error) {
      if (!(error instanceof AddressLookupUnavailableError)) throw error;
      throw new PrCheckWebError(
        true,
        `${doing} failed: DNS did not answer for the address`,
        { cause: error },
      );
    }
    const [first] = addresses;
    // Never the host in the message: it comes from the repository.
    if (first === undefined)
      throw new PrCheckPageRefusedError(
        `${doing} failed: the address leads nowhere`,
      );
    if (addresses.some(refuse))
      throw new PrCheckPageRefusedError(
        `${doing} failed: the address leads to a private or internal address`,
      );
    return first;
  }

  /**
   * The check is at the socket (as the simulation runner's public-fetch.ts
   * does it): a hostname is resolved once, classified, and the connection is
   * opened to the address that was checked, so nothing is resolved again
   * between the check and the connection. TLS still authenticates the
   * hostname the request named. A redirect opens its own connection, checked
   * the same way.
   */
  const base = buildConnector({});
  const connect: buildConnector.connector = (connection, callback) => {
    publicAddress('Connecting to a PR check address', connection.hostname).then(
      (address) => {
        const servername =
          connection.servername ??
          (isIP(connection.hostname) === 0 ? connection.hostname : undefined);
        base(
          {
            ...connection,
            hostname: address,
            ...(servername === undefined ? {} : { servername }),
          },
          callback,
        );
      },
      (error: unknown) => {
        callback(
          error instanceof Error
            ? error
            : new PrCheckWebError(true, 'Resolving a PR check address failed', {
                cause: error,
              }),
          null,
        );
      },
    );
  };
  const dispatcher = new Agent({ connect });

  /** Only https is read: anything else is not a preview agents can reach. */
  function assertHttps(doing: string, url: URL): void {
    if (url.protocol !== 'https:')
      throw new PrCheckPageRefusedError(
        `${doing} failed: the address is not https`,
      );
  }

  async function request(
    doing: string,
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    assertHttps(doing, new URL(url));
    try {
      return await fetch(url, {
        ...init,
        // The caller's own signal when one read spans several requests.
        signal: init.signal ?? AbortSignal.timeout(config.requestTimeoutMs),
        // Node's fetch takes this dispatcher at run time; its type names the
        // copy of undici's types Node bundles, not the package's.
        dispatcher: dispatcher as unknown as NonNullable<
          RequestInit['dispatcher']
        >,
      });
    } catch (error) {
      // A refusal at the socket is ours to name, as is DNS not answering.
      if (
        error instanceof TypeError &&
        (error.cause instanceof PrCheckPageRefusedError ||
          error.cause instanceof PrCheckWebError)
      )
        throw error.cause;
      // Reset, TLS or the timeout: nothing was answered.
      throw new PrCheckWebError(
        true,
        `${doing} failed: the request did not complete`,
        { cause: error },
      );
    }
  }

  async function body<T>(
    doing: string,
    read: () => Promise<T>,
    status: number,
  ): Promise<T> {
    try {
      return await read();
    } catch (error) {
      throw new PrCheckWebError(
        true,
        `${doing} failed: the answer (${String(status)}) did not arrive whole`,
        { cause: error },
      );
    }
  }

  function refused(doing: string, status: number): PrCheckWebError {
    return new PrCheckWebError(
      retriableStatus(status),
      `${doing} failed: it answered ${String(status)}`,
    );
  }

  return {
    close: () => dispatcher.close(),

    fetchPublic(input, init) {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.username || url.password)
        throw new PrCheckPageRefusedError(
          'Public HTTPS does not accept credentials in the URL',
        );
      return request('Reading a public HTTPS endpoint', url.href, {
        ...init,
        credentials: 'omit',
        redirect: 'error',
      });
    },

    async certificateExpiry(url, signal) {
      const doing = 'Reading a public TLS certificate';
      assertHttps(doing, url);
      const hostname = url.hostname.replace(/^\[|\]$/gu, '');
      const address = await publicAddress(doing, hostname);
      signal.throwIfAborted();
      return new Promise<Date>((resolve, reject) => {
        const socket = connectTls({
          host: address,
          port: url.port ? Number(url.port) : 443,
          ...(isIP(hostname) ? {} : { servername: hostname }),
          // The checked IP is where we connect. Authenticate the name in the URL.
          checkServerIdentity: (_name, certificate) =>
            checkServerIdentity(hostname, certificate),
          rejectUnauthorized: true,
        });
        const abort = () =>
          socket.destroy(
            new PrCheckWebError(true, 'Reading the TLS certificate timed out'),
          );
        signal.addEventListener('abort', abort, { once: true });
        socket.once('close', () => signal.removeEventListener('abort', abort));
        socket.once('error', (cause) =>
          reject(
            new PrCheckWebError(true, 'Reading the TLS certificate failed', {
              cause,
            }),
          ),
        );
        socket.once('secureConnect', () => {
          const expiry = new Date(socket.getPeerCertificate().valid_to);
          socket.destroy();
          if (Number.isNaN(expiry.getTime())) {
            reject(
              new PrCheckWebError(
                false,
                'The TLS certificate returned no valid expiry',
              ),
            );
            return;
          }
          resolve(expiry);
        });
      });
    },

    async packageBuildExists(url) {
      const doing = 'Looking for a package build on pkg.pr.new';
      const response = await request(doing, url, { method: 'HEAD' });
      if (response.status === 200) return true;
      if (response.status === 404) return false;
      throw refused(doing, response.status);
    },

    async readNpmPackument(packageName) {
      const doing = "Reading the package's npm metadata";
      // The full document: the abbreviated one has no `time`, which the
      // build's version entry takes.
      const response = await request(
        doing,
        `${REGISTRY_URL}/${packageName.replace('/', '%2f')}`,
        { headers: { accept: 'application/json' } },
      );
      if (response.status !== 200) throw refused(doing, response.status);
      const text = await body(doing, () => response.text(), response.status);
      try {
        return JSON.parse(text) as unknown;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new PrCheckWebError(
          false,
          `${doing} failed: npm answered something that is not JSON`,
          { cause: error },
        );
      }
    },

    async downloadPackage(url) {
      const doing = "Downloading the package build's tarball";
      const response = await request(doing, url, {});
      if (response.status !== 200) throw refused(doing, response.status);
      return new Uint8Array(
        await body(doing, () => response.arrayBuffer(), response.status),
      );
    },

    async readPage(url) {
      const doing = 'Reading a docs page';
      // One timeout for the whole read, every redirect hop included: hops
      // that each answer in time cannot keep it going.
      const signal = AbortSignal.timeout(config.requestTimeoutMs);
      // Redirects are followed by hand, as the readiness collector follows
      // them, so every hop's address is checked before it is asked; a hop
      // off the first host is allowed, since docs sites send readers to
      // another host of theirs. A loop is caught by the addresses visited.
      let at = new URL(url);
      const visited = new Set<string>();
      for (;;) {
        if (visited.has(at.href))
          throw new PrCheckWebError(
            false,
            `${doing} failed: a redirect leads back to an address already visited`,
          );
        visited.add(at.href);
        // eslint-disable-next-line no-await-in-loop
        const response = await request(doing, at.href, {
          redirect: 'manual',
          signal,
        });
        const location = REDIRECTS.has(response.status)
          ? response.headers.get('location')
          : null;
        if (location === null) {
          return {
            status: response.status,
            // eslint-disable-next-line no-await-in-loop
            body: await body(doing, () => response.text(), response.status),
          };
        }
        if (!URL.canParse(location, at.href))
          throw new PrCheckWebError(
            false,
            `${doing} failed: a redirect's Location is not an address`,
          );
        at = new URL(location, at);
      }
    },

    async readMcpTools(url) {
      const doing = "Listing a hosted MCP server's tools";
      // Every request the client makes is checked first, and none follows
      // a redirect: an MCP endpoint answers where it is.
      const checked: typeof fetch = async (input, init) => {
        const address = new URL(
          input instanceof Request ? input.url : String(input),
        );
        return request(doing, address.href, { ...init, redirect: 'error' });
      };
      const mcp = new Client(MCP_CLIENT);
      try {
        await mcp.connect(
          new StreamableHTTPClientTransport(new URL(url), { fetch: checked }),
        );
      } catch (error) {
        if (
          error instanceof SdkHttpError &&
          (error.status === 401 || error.status === 403)
        )
          return { kind: 'needs_sign_in' };
        if (error instanceof SdkHttpError)
          throw new PrCheckWebError(
            retriableStatus(error.status),
            `${doing} failed: it answered ${String(error.status)}`,
            { cause: error },
          );
        throw error;
      }
      try {
        const listed = await mcp.listTools();
        const tools: McpTool[] = listed.tools.map((tool) => ({
          name: tool.name,
          description: tool.description ?? null,
          inputSchema: tool.inputSchema,
        }));
        return { kind: 'tools', tools };
      } finally {
        await mcp.close();
      }
    },
  };
}
