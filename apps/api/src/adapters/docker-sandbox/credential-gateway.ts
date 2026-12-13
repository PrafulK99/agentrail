import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { Agent as HttpAgent, type IncomingMessage } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Proxy } from 'http-mitm-proxy';
import { hostedUrlPolicy } from '@agentrail/readiness-probe';

class SandboxGatewayError extends Error {
  override readonly name = 'SandboxGatewayError';
}

function proxyAuthorization(
  request: IncomingMessage | undefined,
): string | undefined {
  return request?.headers['proxy-authorization'];
}

export interface CredentialRule {
  readonly host: string;
  readonly pathPrefix?: string;
  readonly headers: Readonly<Record<string, string>>;
}

export function credentialHeaders(rules: readonly CredentialRule[], url: URL) {
  if (url.protocol !== 'https:' || url.port !== '') return {};
  return Object.assign(
    {},
    ...rules
      .filter(
        ({ host, pathPrefix }) =>
          host.toLowerCase() === url.hostname &&
          (pathPrefix === undefined ||
            url.pathname === pathPrefix ||
            url.pathname.startsWith(
              pathPrefix.endsWith('/') ? pathPrefix : pathPrefix + '/',
            )),
      )
      .map(({ headers }) => headers),
  ) as Record<string, string>;
}

/** Broker credentials at the host, with one disposable identity and CA per sandbox. */
export async function startCredentialGateway(input: {
  rules: readonly CredentialRule[];
  bindHost: string;
  sandboxHost: string;
}): Promise<{ proxyUrl: string; caFile: string; close(): Promise<void> }> {
  const token = randomBytes(32).toString('hex');
  const auth = Buffer.from(
    `Basic ${Buffer.from(`sandbox:${token}`).toString('base64')}`,
  );
  const authorized = (value: string | undefined) => {
    const test = Buffer.from(value ?? '');
    return test.length === auth.length && timingSafeEqual(test, auth);
  };
  const directory = await mkdtemp(join(tmpdir(), 'agentrail-sandbox-gateway-'));
  const proxy = new Proxy();
  const guardedLookup: NonNullable<
    ConstructorParameters<typeof HttpAgent>[0]
  >['lookup'] = (hostname, options, callback) => {
    void lookup(hostname, { all: true, family: options.family }).then(
      (addresses) => {
        const [first] = addresses;
        if (
          !first ||
          addresses.some(
            ({ address }) => !hostedUrlPolicy.admitsAddress(address),
          )
        ) {
          callback(
            new SandboxGatewayError('The gateway refused a non-public address'),
            '',
            0,
          );
          return;
        }
        if (options.all) callback(null, addresses);
        else callback(null, first.address, first.family);
      },
      (error: Error) => callback(error, '', 0),
    );
  };
  const httpAgent = new HttpAgent({ lookup: guardedLookup });
  const httpsAgent = new HttpsAgent({ lookup: guardedLookup });
  proxy.onConnect((request, socket, _head, next) => {
    if (!authorized(request.headers['proxy-authorization'])) {
      socket.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n',
      );
      return;
    }
    if (!/^[a-z\d.-]+:\d{1,5}$/iu.test(request.url ?? '')) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    next();
  });
  proxy.onRequest((ctx, next) => {
    const request = ctx.clientToProxyRequest;
    const connect = ctx.isSSL ? ctx.connectRequest : request;
    if (!authorized(proxyAuthorization(connect))) {
      ctx.proxyToClientResponse.writeHead(407).end();
      return;
    }
    const outgoing = ctx.proxyToServerRequestOptions;
    if (!outgoing?.path.startsWith('/')) {
      ctx.proxyToClientResponse.writeHead(400).end();
      return;
    }
    const destination = URL.parse(
      `${ctx.isSSL ? 'https:' : 'http:'}//${outgoing.host}:${String(outgoing.port ?? (ctx.isSSL ? 443 : 80))}${outgoing.path}`,
    );
    if (
      !destination ||
      (ctx.isSSL &&
        destination.host !== URL.parse(`https://${connect.url ?? ''}`)?.host) ||
      (!ctx.isSSL &&
        input.rules.some(
          ({ host }) => host.toLowerCase() === destination.hostname,
        ))
    ) {
      ctx.proxyToClientResponse.writeHead(403).end();
      return;
    }
    // An IP literal bypasses Node's lookup callback.
    const address = destination.hostname.replace(/^\[|\]$/gu, '');
    if (isIP(address) && !hostedUrlPolicy.admitsAddress(address)) {
      ctx.proxyToClientResponse.writeHead(403).end();
      return;
    }
    Object.assign(
      outgoing.headers,
      credentialHeaders(input.rules, destination),
    );
    next();
  });
  proxy.onWebSocketConnection((ctx, next) => {
    // The HTTP proxy's websocket path has no DNS-pinning hook.
    ctx.clientToProxyWebSocket?.close(1008);
    next(
      new SandboxGatewayError(
        'The sandbox credential gateway requires HTTP for credential injection',
      ),
    );
  });
  function closeProxy() {
    if (proxy.httpServer) proxy.close();
    httpAgent.destroy();
    httpsAgent.destroy();
  }
  const close = async () => {
    try {
      closeProxy();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
  try {
    await new Promise<void>((resolve, reject) => {
      proxy.listen(
        {
          host: input.bindHost,
          port: 0,
          sslCaDir: directory,
          forceSNI: true,
          httpAgent,
          httpsAgent,
        },
        (error?: Error | null) => {
          if (error) reject(error);
          else resolve();
        },
      );
    });
  } catch (error: unknown) {
    await close();
    throw error;
  }
  return {
    proxyUrl: `http://sandbox:${token}@${input.sandboxHost}:${String(proxy.httpPort)}`,
    caFile: join(directory, 'certs', 'ca.pem'),
    close,
  };
}
