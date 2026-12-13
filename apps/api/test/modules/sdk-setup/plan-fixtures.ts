import type {
  PlanInput,
  PlanRepositoryInput,
  PlanServiceInput,
} from '../../../src/modules/sdk-setup/domain/planner.js';

/**
 * The HLD's worked example:
 * `example-org/web` (Next.js on www.example.com), `example-org/api`
 * (Fastify on api.example.com) and the monorepo `example-org/platform`
 * (`apps/dashboard`, Next.js on app.example.com; `packages/cli`, a Node
 * command-line tool). The workspace has one browser source.
 */

export const PLAN_ID = '01a1f000-0000-7000-8000-000000000001';
export const WEB = '01a1f000-0000-7000-8000-0000000000a1';
export const API = '01a1f000-0000-7000-8000-0000000000a2';
export const PLATFORM = '01a1f000-0000-7000-8000-0000000000a3';
export const BROWSER_SOURCE = '01a1f000-0000-7000-8000-0000000000b1';
export const BROWSER_KEY = `ajp_${'k'.repeat(43)}`;
const COMMIT = 'c'.repeat(40);

let next = 0;
export function serviceId(): string {
  next += 1;
  return `01a1f000-0000-7000-8000-${String(next).padStart(12, '0')}`;
}

export function service(
  overrides: Partial<PlanServiceInput> &
    Pick<PlanServiceInput, 'kind' | 'appPath'>,
): PlanServiceInput {
  return {
    id: serviceId(),
    runtime: 'javascript',
    framework: overrides.kind === 'cli' ? 'Commander' : 'Next.js',
    manifestPath:
      overrides.appPath === '.'
        ? 'package.json'
        : `${overrides.appPath}/package.json`,
    existingSdk: null,
    selected: true,
    serviceName: overrides.appPath === '.' ? 'app' : overrides.appPath,
    hosts: [],
    journeySourceId: null,
    ...overrides,
  };
}

/** A Next.js app: a browser site, its edge and its server, on `host`. */
export function nextApp(appPath: string, host: string): PlanServiceInput[] {
  return (['browser', 'edge', 'server'] as const).map((kind) =>
    service({ kind, appPath, hosts: [host] }),
  );
}

export function repository(
  id: string,
  fullName: string,
  services: readonly PlanServiceInput[],
  githubRepositoryId = '1001',
): PlanRepositoryInput {
  return {
    id,
    githubRepositoryId,
    fullName,
    defaultBranch: 'main',
    discoveredCommit: COMMIT,
    services,
  };
}

export function workedExample(): {
  readonly input: PlanInput;
  readonly ids: {
    readonly webBrowser: string;
    readonly apiServer: string;
    readonly dashboardBrowser: string;
    readonly cli: string;
  };
} {
  const web = nextApp('.', 'www.example.com');
  const api = service({
    kind: 'server',
    appPath: '.',
    framework: 'Fastify',
    serviceName: 'api',
    hosts: ['api.example.com'],
  });
  const dashboard = nextApp('apps/dashboard', 'app.example.com');
  const cli = service({ kind: 'cli', appPath: 'packages/cli' });
  return {
    input: {
      repositories: [
        repository(WEB, 'example-org/web', web, '1001'),
        repository(API, 'example-org/api', [api], '1002'),
        repository(
          PLATFORM,
          'example-org/platform',
          [...dashboard, cli],
          '1003',
        ),
      ],
      sources: [
        {
          id: BROWSER_SOURCE,
          kind: 'browser',
          label: 'Website',
          publicKey: BROWSER_KEY,
        },
      ],
    },
    ids: {
      webBrowser: first(web).id,
      apiServer: api.id,
      dashboardBrowser: first(dashboard).id,
      cli: cli.id,
    },
  };
}

function first<T>(list: readonly T[]): T {
  const [one] = list;
  if (one === undefined) throw new Error('an empty list');
  return one;
}
