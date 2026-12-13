import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { basename } from 'node:path';
import {
  CaptureSandboxStartError,
  type CaptureSandboxes,
} from '../../ports/capture-sandbox.js';
import {
  DiscoverySandboxStartError,
  type DiscoverySandboxes,
} from '../../ports/discovery-sandbox.js';
import {
  JOURNEY_SANDBOX_TIME_LIMIT_MS,
  JourneySandboxStartError,
  type JourneySandboxes,
} from '../../ports/journey-sandbox.js';
import {
  startCredentialGateway,
  type CredentialRule,
} from './credential-gateway.js';
import {
  createDockerSandboxRuntime,
  DEFAULT_SANDBOX_USER,
  ensureInternalSandboxNetwork,
  runDocker,
  writeDockerInput,
} from './runtime.js';

const INPUT = '/tmp/agentrail-sandbox-input';

function isLocalHostAddress(address: string): boolean {
  return Object.values(networkInterfaces()).some(
    (entries) => entries?.some((entry) => entry.address === address) ?? false,
  );
}

export function createDockerSandboxes(settings: {
  journeyImage: string;
  discoveryImage?: string;
  captureImage?: string;
  captureEntrypoint?: string;
  reportFailure: (error: unknown) => void;
}) {
  const runtime = createDockerSandboxRuntime(runDocker, settings.reportFailure);
  const launches = new Map<string, Promise<() => Promise<void>>>();
  let internalNetwork:
    Promise<{ network: string; gatewayIp: string }> | undefined;

  async function launch(input: {
    name: string;
    image: string;
    rules: readonly CredentialRule[];
    files: Readonly<Record<string, string | Buffer>>;
    environment?: Readonly<Record<string, string>>;
    arguments: readonly string[];
    timeoutMs: number;
    cpu: number;
  }): Promise<() => Promise<void>> {
    internalNetwork ??= ensureInternalSandboxNetwork(runDocker);
    let networkInfo: { network: string; gatewayIp: string };
    try {
      networkInfo = await internalNetwork;
    } catch (error: unknown) {
      internalNetwork = undefined;
      throw error;
    }
    const directBridge = isLocalHostAddress(networkInfo.gatewayIp);
    const gateway = await startCredentialGateway({
      rules: input.rules,
      bindHost: directBridge ? networkInfo.gatewayIp : '127.0.0.1',
      sandboxHost: directBridge
        ? networkInfo.gatewayIp
        : 'host.docker.internal',
    });
    try {
      const proxy = gateway.proxyUrl;
      await runtime.start({
        ...input,
        network: networkInfo.network,
        environment: {
          HOME: '/tmp/home',
          npm_config_cache: '/tmp/npm-cache',
          ...input.environment,
          HTTPS_PROXY: proxy,
          HTTP_PROXY: proxy,
          NODE_USE_ENV_PROXY: '1',
          NODE_EXTRA_CA_CERTS: INPUT + '/gateway-ca.pem',
          AGENTRAIL_SANDBOX_UPSTREAM: proxy,
        },
        options: directBridge
          ? []
          : ['--add-host=host.docker.internal:host-gateway'],
        arguments: [
          'sh',
          '-ec',
          'while [ ! -f /tmp/agentrail-sandbox-input/ready ]; do sleep 0.1; done; exec "$@"',
          'sandbox',
          ...input.arguments,
        ],
      });
      await runDocker([
        'exec',
        '--user',
        DEFAULT_SANDBOX_USER,
        input.name,
        'mkdir',
        '-m',
        '0700',
        INPUT,
      ]);
      const files = {
        ...input.files,
        'gateway-ca.pem': await readFile(gateway.caFile),
      };
      for (const [name, contents] of Object.entries(files)) {
        await writeDockerInput(
          [
            'exec',
            '-i',
            '--user',
            DEFAULT_SANDBOX_USER,
            input.name,
            'sh',
            '-ec',
            'umask 077; cat > "$1"',
            'sandbox-input',
            INPUT + '/' + name,
          ],
          contents,
        );
      }
      await runDocker([
        'exec',
        '--user',
        DEFAULT_SANDBOX_USER,
        input.name,
        'touch',
        INPUT + '/ready',
      ]);
    } catch (error: unknown) {
      try {
        await runtime.stop(input.name);
      } catch (cleanupError: unknown) {
        settings.reportFailure(cleanupError);
      } finally {
        await gateway.close();
      }
      throw error;
    }

    const deadline = setTimeout(() => {
      void stop(input.name).catch(settings.reportFailure);
    }, input.timeoutMs).unref();
    return async () => {
      clearTimeout(deadline);
      await gateway.close();
    };
  }

  async function start(input: Parameters<typeof launch>[0]): Promise<void> {
    const previous = launches.get(input.name);
    if (previous) {
      await previous;
      return;
    }
    const started = launch(input);
    launches.set(input.name, started);
    try {
      await started;
    } catch (error: unknown) {
      launches.delete(input.name);
      throw error;
    }
  }

  async function stop(name: string): Promise<void> {
    const started = launches.get(name);
    const dispose = started ? await started : undefined;
    try {
      await runtime.stop(name);
    } finally {
      launches.delete(name);
      await dispose?.();
    }
  }

  const journey: JourneySandboxes = {
    async start({ journeyId, program, environment, credentialHeaders }) {
      try {
        const file = basename(program.fileName);
        const rules: CredentialRule[] = Object.entries(credentialHeaders).map(
          ([host, headers]) => ({ host, headers }),
        );
        const report = URL.parse(environment.REPORT_URL ?? '');
        const reportToken = environment.REPORT_TOKEN;
        if (report && reportToken)
          rules.push({
            host: report.hostname,
            pathPrefix: report.pathname,
            headers: { authorization: `Bearer ${reportToken}` },
          });
        await start({
          name: 'journey-' + journeyId,
          image: settings.journeyImage,
          rules,
          files: {
            [file]: program.source,
            'package.json': JSON.stringify({
              private: true,
              type: 'module',
              dependencies: program.dependencies,
            }),
          },
          environment: { ...environment, REPORT_TOKEN: 'sandbox-gateway' },
          arguments: [
            'sh',
            '-ec',
            'mkdir -p /tmp/journey; cd /tmp/journey; cp /tmp/agentrail-sandbox-input/package.json .; cp "/tmp/agentrail-sandbox-input/$1" .; npm install --no-audit --no-fund; exec node "./$1"',
            'journey',
            file,
          ],
          timeoutMs: JOURNEY_SANDBOX_TIME_LIMIT_MS,
          cpu: 1,
        });
      } catch (error: unknown) {
        throw new JourneySandboxStartError(
          'Docker could not start the journey sandbox',
          { cause: error },
        );
      }
    },
    stop: (id) => stop('journey-' + id),
  };

  const discovery: DiscoverySandboxes = {
    async start({ attemptId, input, timeLimitMs, vcpus, credentialHeaders }) {
      if (!settings.discoveryImage)
        throw new DiscoverySandboxStartError(
          'A Docker discovery image is required',
        );
      try {
        await start({
          name: 'attempt-' + attemptId,
          image: settings.discoveryImage,
          rules: credentialHeaders,
          files: { 'attempt.json': JSON.stringify(input) },
          arguments: [
            'sh',
            '-ec',
            'umask 077; mv /tmp/agentrail-sandbox-input/attempt.json /run/argus/attempt.json; exec node /usr/local/lib/argus/discovery/attempt-recorder.ts',
          ],
          timeoutMs: timeLimitMs,
          cpu: vcpus,
        });
      } catch (error: unknown) {
        throw new DiscoverySandboxStartError(
          'Docker could not start the discovery sandbox',
          { cause: error },
        );
      }
    },
    stop: (id) => stop('attempt-' + id),
  };

  const capture: CaptureSandboxes = {
    async start({
      captureRequestId,
      input,
      timeLimitMs,
      vcpus,
      credentialHeaders,
    }) {
      if (!settings.captureImage)
        throw new CaptureSandboxStartError(
          'A Docker capture image is required',
        );
      try {
        await start({
          name: 'capture-' + captureRequestId,
          image: settings.captureImage,
          rules: credentialHeaders,
          files: { 'capture.json': JSON.stringify(input) },
          arguments: [
            'node',
            settings.captureEntrypoint ?? '/workspace/capture-report.js',
            INPUT + '/capture.json',
          ],
          timeoutMs: timeLimitMs,
          cpu: vcpus,
        });
      } catch (error: unknown) {
        throw new CaptureSandboxStartError(
          'Docker could not start the capture sandbox',
          { cause: error },
        );
      }
    },
    stop: (id) => stop('capture-' + id),
  };
  return {
    journey,
    discovery,
    capture,
    async close() {
      const outcomes = await Promise.allSettled([...launches.keys()].map(stop));
      for (const outcome of outcomes)
        if (outcome.status === 'rejected')
          settings.reportFailure(outcome.reason);
    },
  };
}
