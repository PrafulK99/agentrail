import { createServer } from 'node:net';
import {
  GenericContainer,
  TestContainers,
  Wait,
  type StartedTestContainer,
} from 'testcontainers';

export interface InngestDevServer {
  url: string;
  stop(): Promise<void>;
}

/**
 * One complete construction of the fixture: the Inngest client, the Fastify
 * app, and its listener. The client embeds the Dev Server host port in its
 * `baseUrl`, so a port that turns out to be taken invalidates the whole
 * attempt, not just the container.
 */
export interface InngestFixtureAttempt {
  readonly appPort: number;
  close(): Promise<void>;
}

const MAX_ATTEMPTS = 3;

/**
 * Builds the fixture, runs `body` against it, and always tears it down.
 *
 * Reserving a port and then handing the number to Docker is a check-to-use
 * race: the reservation is released before the container binds. Retrying the
 * same number would re-enter the same race, so each attempt reserves a fresh
 * port and rebuilds the client, app, and listener around it.
 *
 * Only a host-port bind collision is retried. A startup timeout, an image pull
 * failure, or anything thrown by `body` propagates unchanged.
 */
export async function withInngestDevServer<
  TAttempt extends InngestFixtureAttempt,
  TResult,
>(
  createAttempt: (hostPort: number) => Promise<TAttempt>,
  body: (attempt: TAttempt, server: InngestDevServer) => Promise<TResult>,
): Promise<TResult> {
  let lastCollision: unknown;
  for (let attemptNumber = 1; attemptNumber <= MAX_ATTEMPTS; attemptNumber++) {
    const hostPort = await reserveLoopbackPort();
    const attempt = await createAttempt(hostPort);

    let server: InngestDevServer;
    try {
      server = await startInngestDevServer(attempt.appPort, hostPort);
    } catch (error) {
      // Classify before tearing down: if `close()` rejects, the collision
      // diagnosis must not be replaced by the teardown's error, which would
      // turn a retryable failure into a hard one.
      const collided = isHostPortCollision(error);
      await attempt.close();
      if (!collided) throw error;
      lastCollision = error;
      continue;
    }

    try {
      return await body(attempt, server);
    } finally {
      // Nested so a rejecting container stop cannot skip `attempt.close()`.
      // The draining scenario releases its in-flight invocation there, so
      // skipping it would hang teardown and leak the Fastify listener.
      try {
        await server.stop();
      } finally {
        await attempt.close();
      }
    }
  }

  throw new Error(
    `Unable to start the Inngest Dev Server in ${MAX_ATTEMPTS} attempts; every reserved host port was taken before the container could bind`,
    { cause: lastCollision },
  );
}

export async function startInngestDevServer(
  appPort: number,
  hostPort: number,
): Promise<InngestDevServer> {
  await TestContainers.exposeHostPorts(appPort);
  let container: StartedTestContainer | undefined;
  try {
    container = await new GenericContainer('inngest/inngest:v1.22.0')
      .withCommand([
        'inngest',
        'dev',
        '--no-discovery',
        '--sdk-url',
        `http://host.testcontainers.internal:${appPort}/api/inngest`,
      ])
      .withExposedPorts({ container: 8288, host: hostPort })
      .withWaitStrategy(Wait.forHttp('/', 8288).forStatusCode(200))
      .withStartupTimeout(30_000)
      .start();
  } catch (error) {
    await container?.stop();
    throw new Error(
      `Unable to bind the reserved Inngest Dev Server host port ${hostPort}`,
      { cause: error },
    );
  }
  return serverFrom(container);
}

/**
 * Reserves an OS-assigned loopback port by binding and immediately releasing
 * it. The number is a hint only: nothing holds the port between here and the
 * container's own bind, which is why callers retry.
 */
export async function reserveLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  if (!address || typeof address === 'string') {
    throw new Error('Unable to reserve an OS-assigned loopback port');
  }
  return address.port;
}

/**
 * Docker reports a taken host port through the daemon rather than as a typed
 * error, so the cause chain is matched against the phrasings it uses. An
 * unrecognized failure is deliberately not retried: retrying a startup timeout
 * would turn a slow run into a very slow one and hide the real fault.
 */
function isHostPortCollision(error: unknown): boolean {
  const signatures = [
    'address already in use',
    'port is already allocated',
    'ports are not available',
    'eaddrinuse',
  ];
  for (let current: unknown = error, depth = 0; depth < 8; depth++) {
    if (!(current instanceof Error)) return false;
    const text = current.message.toLowerCase();
    if (signatures.some((signature) => text.includes(signature))) return true;
    current = current.cause;
  }
  return false;
}

function serverFrom(container: StartedTestContainer): InngestDevServer {
  return {
    url: `http://${container.getHost()}:${container.getMappedPort(8288)}`,
    stop: async () => {
      await container.stop();
    },
  };
}
