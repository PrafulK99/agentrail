import { request as httpRequest } from 'node:http';
import { expect, it, vi } from 'vitest';
import {
  credentialHeaders,
  startCredentialGateway,
} from '../../../src/adapters/docker-sandbox/credential-gateway.js';
import {
  createDockerSandboxRuntime,
  DEFAULT_SANDBOX_USER,
  ensureInternalSandboxNetwork,
  parseDockerContainerId,
  SANDBOX_INTERNAL_NETWORK,
} from '../../../src/adapters/docker-sandbox/runtime.js';

const id = 'a'.repeat(64);

it('runs a hardened non-root read-only container on an internal network and forces removal at its deadline', async () => {
  vi.useFakeTimers();
  try {
    const command = vi.fn((args: readonly string[]) =>
      Promise.resolve(args[0] === 'run' ? `${id}\n` : ''),
    );
    const reportFailure = vi.fn();
    const runtime = createDockerSandboxRuntime(command, reportFailure);
    await runtime.start({
      name: 'test-run',
      image: 'example.com/sandbox:fixture',
      cpu: 2,
      timeoutMs: 100,
      network: SANDBOX_INTERNAL_NETWORK,
      arguments: ['node', '/tmp/entry.js'],
    });
    const runArgs = command.mock.calls[0]?.[0] ?? [];
    expect(runArgs).toEqual(
      expect.arrayContaining([
        '--read-only',
        '--user',
        DEFAULT_SANDBOX_USER,
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--pids-limit=512',
        '--memory=4096m',
        '--cpus=2',
        '--tmpfs=/tmp:rw,nosuid,nodev,mode=1777',
        '--tmpfs=/run/argus:rw,nosuid,nodev,uid=1000,gid=1000,mode=0700',
        '--network',
        SANDBOX_INTERNAL_NETWORK,
        '--rm',
      ]),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(command).toHaveBeenCalledWith(['rm', '-f', id]);
    expect(reportFailure).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('clears the running entry even if docker rm -f fails', async () => {
  const command = vi
    .fn<(args: readonly string[]) => Promise<string>>()
    .mockResolvedValueOnce(`${id}\n`)
    .mockRejectedValueOnce(new Error('daemon busy'))
    .mockResolvedValueOnce(`${id}\n`);
  const runtime = createDockerSandboxRuntime(command, vi.fn());
  await runtime.start({
    name: 'retry-run',
    image: 'example.com/sandbox:fixture',
    cpu: 1,
    timeoutMs: 60_000,
    arguments: ['node', '/tmp/entry.js'],
  });
  await expect(runtime.stop('retry-run')).rejects.toThrow('daemon busy');
  await runtime.start({
    name: 'retry-run',
    image: 'example.com/sandbox:fixture',
    cpu: 1,
    timeoutMs: 60_000,
    arguments: ['node', '/tmp/entry.js'],
  });
  expect(command).toHaveBeenCalledTimes(3);
});

it('creates an internal bridge network when missing and rejects non-internal networks', async () => {
  const notFound = Object.assign(new Error('missing'), {
    stderr: 'Error: No such network: agentrail-sandbox-internal',
  });
  const createCmd = vi
    .fn<(args: readonly string[]) => Promise<string>>()
    .mockRejectedValueOnce(notFound)
    .mockResolvedValueOnce('net-id\n')
    .mockResolvedValueOnce('true 172.29.0.1\n');
  await expect(ensureInternalSandboxNetwork(createCmd)).resolves.toEqual({
    network: SANDBOX_INTERNAL_NETWORK,
    gatewayIp: '172.29.0.1',
  });
  expect(createCmd).toHaveBeenNthCalledWith(2, [
    'network',
    'create',
    '--internal',
    '--driver',
    'bridge',
    SANDBOX_INTERNAL_NETWORK,
  ]);

  const nonInternalCmd = vi.fn(() => Promise.resolve('false 172.17.0.1\n'));
  await expect(ensureInternalSandboxNetwork(nonInternalCmd)).rejects.toThrow(
    /internal bridge network/,
  );
});

it('rejects output that is not a single detached Docker container ID', () => {
  expect(parseDockerContainerId(`${id}\n`)).toBe(id);
  expect(() => parseDockerContainerId(`${id}\nwarning`)).toThrow();
});

it('scopes credential headers to https default port, matching host, and path prefix', () => {
  const rules = [
    {
      host: 'api.example.com',
      pathPrefix: '/v1/report',
      headers: { authorization: 'Bearer secret' },
    },
  ];
  expect(
    credentialHeaders(rules, new URL('https://api.example.com/v1/report/123')),
  ).toEqual({ authorization: 'Bearer secret' });
  expect(
    credentialHeaders(rules, new URL('http://api.example.com/v1/report/123')),
  ).toEqual({});
  expect(
    credentialHeaders(
      rules,
      new URL('https://api.example.com:8443/v1/report/123'),
    ),
  ).toEqual({});
  expect(
    credentialHeaders(rules, new URL('https://api.example.com/v1/other')),
  ).toEqual({});
  expect(
    credentialHeaders(rules, new URL('https://evil.example.com/v1/report/123')),
  ).toEqual({});
});

it('refuses unauthenticated proxy requests, plain HTTP to credential hosts, and private IP literals', async () => {
  const gateway = await startCredentialGateway({
    rules: [
      {
        host: 'api.example.com',
        headers: { authorization: 'Bearer secret-token' },
      },
    ],
    bindHost: '127.0.0.1',
    sandboxHost: '127.0.0.1',
  });
  try {
    const proxy = new URL(gateway.proxyUrl);
    const authHeader = `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}`;

    const sendViaProxy = (
      targetUrl: string,
      includeAuth: boolean,
    ): Promise<number> =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            host: proxy.hostname,
            port: Number(proxy.port),
            method: 'GET',
            path: targetUrl,
            headers: includeAuth ? { 'proxy-authorization': authHeader } : {},
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });

    expect(await sendViaProxy('http://example.com/', false)).toBe(407);
    expect(await sendViaProxy('http://api.example.com/v1/messages', true)).toBe(
      403,
    );
    expect(
      await sendViaProxy('http://169.254.169.254/latest/meta-data/', true),
    ).toBe(403);
    expect(await sendViaProxy('http://127.0.0.1:8080/', true)).toBe(403);
  } finally {
    await gateway.close();
  }
});
