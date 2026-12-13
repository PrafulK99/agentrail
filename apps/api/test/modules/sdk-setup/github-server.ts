import { createHash, generateKeyPairSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A GitHub that remembers, over real HTTP on a local port, for the publish
 * and pull request tracking tests: SDK setup's adapter
 * (`github-sdk-setup.ts`) talks to it as it talks to GitHub, and the test
 * reads and changes what the repository holds between runs, as a person
 * pushing to a branch or merging a pull request would.
 *
 * Synthetic: every answer is written from GitHub's REST reference
 * (installations, the Git Database, pulls), trimmed to the fields the
 * adapter reads, because no app with write access exists yet to capture
 * from (`provider-fixture`). Normal CI never calls GitHub.
 */

export const { privateKey: TEST_APP_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

export interface ServedPullRequest {
  number: number;
  head: string;
  base: string;
  state: 'open' | 'closed';
  merged: boolean;
  draft: boolean;
  title: string;
  body: string;
  updatedAt: string;
}

export interface ServedRepository {
  readonly id: number;
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string;
  /** Branch → commit. */
  readonly refs: Map<string, string>;
  readonly pulls: ServedPullRequest[];
}

interface ServedCommit {
  readonly tree: string;
  readonly parent: string | null;
  readonly message: string;
}

export interface Received {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const sha1 = (text: string | Buffer) =>
  createHash('sha1').update(text).digest('hex');

export interface GithubServer {
  readonly baseUrl: string;
  readonly repositories: Map<number, ServedRepository>;
  readonly received: Received[];
  /** Path → blob, per tree. */
  readonly trees: Map<string, Map<string, string>>;
  readonly commits: Map<string, ServedCommit>;
  /** Blob → bytes. */
  readonly blobs: Map<string, Buffer>;
  /** What the installation holds (GitHub's map). */
  permissions: Record<string, string>;
  /** Runs before each answer, to change what GitHub holds mid-publish. */
  beforeAnswer: ((request: Received) => void) | undefined;
  /** Answers the next matching request with GitHub asking to wait. */
  limitNext: ((request: Received) => boolean) | undefined;
  /** Answers matching requests with a refusal (422). */
  refuse: ((request: Received) => boolean) | undefined;
  /** Answers matching requests with this status and message instead. */
  failWith:
    | ((request: Received) => { status: number; message: string } | undefined)
    | undefined;
  /** A repository with one commit on its default branch, holding `files`. */
  addRepository(input: {
    readonly id: number;
    readonly fullName: string;
    readonly files?: Readonly<Record<string, string>>;
  }): { readonly repository: ServedRepository; readonly baseCommit: string };
  /** A commit of a person's on `branch`, on its current head. */
  push(repositoryId: number, branch: string, message: string): string;
  /** The files at a commit, path → text. */
  filesAt(commit: string): Record<string, string>;
  /** Content-writing requests: what GitHub's 80-a-minute limit counts. */
  writes(): Received[];
  close(): Promise<void>;
}

function treeOf(files: ReadonlyMap<string, string>): string {
  return sha1(JSON.stringify([...files].sort(([a], [b]) => (a < b ? -1 : 1))));
}

export async function serveGithub(): Promise<GithubServer> {
  const repositories = new Map<number, ServedRepository>();
  const received: Received[] = [];
  const trees = new Map<string, Map<string, string>>();
  const commits = new Map<string, ServedCommit>();
  const blobs = new Map<string, Buffer>();
  let clock = Date.parse('2026-11-29T12:00:00Z');
  const tick = () => {
    clock += 1000;
    return new Date(clock).toISOString().replace('.000', '');
  };

  function storeTree(files: Map<string, string>): string {
    const sha = treeOf(files);
    trees.set(sha, files);
    return sha;
  }

  function storeCommit(commit: ServedCommit): string {
    const sha = sha1(`${JSON.stringify(commit)}${String(commits.size)}`);
    commits.set(sha, commit);
    return sha;
  }

  function repositoryJson(repository: ServedRepository) {
    return {
      id: repository.id,
      name: repository.name,
      full_name: `${repository.owner}/${repository.name}`,
      owner: { login: repository.owner },
      private: true,
      default_branch: repository.defaultBranch,
      html_url: `https://github.example.com/${repository.owner}/${repository.name}`,
      clone_url: `https://github.example.com/${repository.owner}/${repository.name}.git`,
      archived: false,
      fork: false,
      pushed_at: '2026-11-27T10:00:00Z',
    };
  }

  function pullJson(repository: ServedRepository, pull: ServedPullRequest) {
    return {
      id: repository.id * 1000 + pull.number,
      number: pull.number,
      html_url: `https://github.example.com/${repository.owner}/${repository.name}/pull/${String(pull.number)}`,
      state: pull.state,
      merged_at: pull.merged ? pull.updatedAt : null,
      updated_at: pull.updatedAt,
      draft: pull.draft,
      head: {
        ref: pull.head,
        sha: repository.refs.get(pull.head) ?? '0'.repeat(40),
      },
      base: { ref: pull.base },
    };
  }

  const holds = (permission: string, level: 'read' | 'write') => {
    const held = server.permissions[permission];
    return level === 'read'
      ? held === 'read' || held === 'write'
      : held === 'write';
  };

  type Answer = readonly [status: number, body?: unknown];

  type Body = Record<string, unknown>;
  const NOT_FOUND: Answer = [404, { message: 'Not Found' }];

  /** The app's own calls: the installation read and the token mint. */
  function answerApp(method: string, url: URL, body: Body): Answer | null {
    if (method === 'GET' && /^\/app\/installations\/[^/]+$/u.test(url.pathname))
      return [
        200,
        {
          id: 1000,
          html_url: 'https://github.example.com/settings/installations/1000',
          permissions: server.permissions,
          events: ['pull_request'],
          suspended_at: null,
        },
      ];
    if (
      method === 'POST' &&
      /^\/app\/installations\/[^/]+\/access_tokens$/u.test(url.pathname)
    ) {
      const ids = (body.repository_ids as number[] | undefined) ?? [];
      const asked = (body.permissions ?? {}) as Record<
        string,
        'read' | 'write'
      >;
      if (!Object.entries(asked).every(([name, level]) => holds(name, level)))
        return [
          403,
          {
            message:
              'The permissions requested are not granted to this installation.',
          },
        ];
      const listed = ids.map((id) => repositories.get(id));
      if (listed.some((one) => one === undefined))
        return [
          422,
          {
            message:
              'There is at least one repository that does not exist or is not accessible',
          },
        ];
      return [
        201,
        {
          token: `synthetic-token-${String(ids.join('-'))}`,
          expires_at: '2026-11-29T13:00:00Z',
          repositories: listed.map((one) =>
            repositoryJson(one as ServedRepository),
          ),
        },
      ];
    }
    return null;
  }

  /** The Git Database's refs. */
  function answerRefs(
    repository: ServedRepository,
    method: string,
    rest: string,
    body: Body,
  ): Answer | null {
    const ref = /^git\/refs?\/heads\/(.+)$/u.exec(rest);
    if (ref?.[1] !== undefined) {
      const branch = decodeURIComponent(ref[1]);
      if (method === 'GET') {
        const sha = repository.refs.get(branch);
        return sha === undefined
          ? [404, { message: 'Not Found' }]
          : [200, { ref: `refs/heads/${branch}`, object: { sha } }];
      }
      if (method === 'PATCH') {
        repository.refs.set(branch, body.sha as string);
        return [
          200,
          { ref: `refs/heads/${branch}`, object: { sha: body.sha } },
        ];
      }
    }
    if (method === 'POST' && rest === 'git/refs') {
      const branch = (body.ref as string).replace(/^refs\/heads\//u, '');
      if (repository.refs.has(branch))
        return [422, { message: 'Reference already exists' }];
      repository.refs.set(branch, body.sha as string);
      return [201, { ref: body.ref, object: { sha: body.sha } }];
    }
    return null;
  }

  /** The Git Database's commits, blobs and trees. */
  function answerObjects(
    method: string,
    rest: string,
    body: Body,
  ): Answer | null {
    const commit = /^git\/commits\/([0-9a-f]+)$/u.exec(rest);
    if (method === 'GET' && commit?.[1] !== undefined) {
      const found = commits.get(commit[1]);
      return found === undefined
        ? [404, { message: 'Not Found' }]
        : [200, { sha: commit[1], tree: { sha: found.tree } }];
    }
    if (method === 'POST' && rest === 'git/blobs') {
      const bytes = Buffer.from(body.content as string, 'base64');
      const sha = sha1(
        Buffer.concat([Buffer.from(`blob ${String(bytes.length)}\0`), bytes]),
      );
      blobs.set(sha, bytes);
      return [201, { sha }];
    }
    if (method === 'POST' && rest === 'git/trees') {
      const base = trees.get(body.base_tree as string);
      if (base === undefined) return [422, { message: 'Invalid tree' }];
      const files = new Map(base);
      for (const entry of body.tree as { path: string; sha: string | null }[]) {
        if (entry.sha === null) files.delete(entry.path);
        else files.set(entry.path, entry.sha);
      }
      return [201, { sha: storeTree(files) }];
    }
    if (method === 'POST' && rest === 'git/commits') {
      const parents = body.parents as string[];
      return [
        201,
        {
          sha: storeCommit({
            tree: body.tree as string,
            parent: parents[0] ?? null,
            message: body.message as string,
          }),
        },
      ];
    }
    return null;
  }

  /** Pull requests: list, open, read and rewrite. */
  function answerPulls(
    repository: ServedRepository,
    method: string,
    rest: string,
    url: URL,
    body: Body,
  ): Answer | null {
    if (rest === 'pulls' && method === 'GET') {
      const head = url.searchParams.get('head');
      const state = url.searchParams.get('state');
      return [
        200,
        repository.pulls
          .filter(
            (pull) =>
              (state === null || pull.state === state) &&
              (head === null || `${repository.owner}:${pull.head}` === head),
          )
          .map((pull) => pullJson(repository, pull)),
      ];
    }
    if (rest === 'pulls' && method === 'POST') {
      if (!repository.refs.has(body.head as string))
        return [422, { message: 'Validation Failed' }];
      const pull: ServedPullRequest = {
        number: repository.pulls.length + 1,
        head: body.head as string,
        base: body.base as string,
        state: 'open',
        merged: false,
        draft: body.draft === true,
        title: body.title as string,
        body: body.body as string,
        updatedAt: tick(),
      };
      repository.pulls.push(pull);
      return [201, pullJson(repository, pull)];
    }
    const pullNumber = /^pulls\/(\d+)$/u.exec(rest);
    if (pullNumber?.[1] !== undefined) {
      const pull = repository.pulls.find(
        (one) => one.number === Number(pullNumber[1]),
      );
      if (pull === undefined) return [404, { message: 'Not Found' }];
      if (method === 'PATCH') {
        pull.body = body.body as string;
        pull.updatedAt = tick();
      }
      return [200, pullJson(repository, pull)];
    }
    return null;
  }

  function answer(request: Received): Answer {
    const { method, path } = request;
    const body = request.body as Body;
    const url = new URL(path, 'http://localhost');
    const app = answerApp(method, url, body);
    if (app !== null) return app;
    const match = /^\/repos\/([^/]+)\/([^/]+)\/(.+)$/u.exec(url.pathname);
    if (match === null) return [404, { message: 'Not Found' }];
    const [, owner, name, rest = ''] = match;
    const repository = [...repositories.values()].find(
      (one) => one.owner === owner && one.name === name,
    );
    if (repository === undefined) return [404, { message: 'Not Found' }];

    return (
      answerRefs(repository, method, rest, body) ??
      answerObjects(method, rest, body) ??
      answerPulls(repository, method, rest, url, body) ??
      NOT_FOUND
    );
  }

  const http: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const one: Received = {
        method: request.method ?? '',
        path: request.url ?? '/',
        body: text === '' ? {} : (JSON.parse(text) as unknown),
      };
      received.push(one);
      server.beforeAnswer?.(one);
      if (server.limitNext?.(one) === true) {
        server.limitNext = undefined;
        response
          .writeHead(403, {
            'content-type': 'application/json',
            'retry-after': '1',
          })
          .end(
            JSON.stringify({
              message: 'You have exceeded a secondary rate limit.',
            }),
          );
        return;
      }
      const failure = server.failWith?.(one);
      if (failure !== undefined) {
        response
          .writeHead(failure.status, { 'content-type': 'application/json' })
          .end(JSON.stringify({ message: failure.message }));
        return;
      }
      const [status, body] =
        server.refuse?.(one) === true
          ? ([422, { message: 'Validation Failed' }] as const)
          : answer(one);
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as AddressInfo;

  const server: GithubServer = {
    baseUrl: `http://127.0.0.1:${String(port)}/`,
    repositories,
    received,
    trees,
    commits,
    blobs,
    permissions: {
      metadata: 'read',
      contents: 'write',
      pull_requests: 'write',
    },
    beforeAnswer: undefined,
    limitNext: undefined,
    refuse: undefined,
    failWith: undefined,
    addRepository({ id, fullName, files = { 'package.json': '{}' } }) {
      const [owner = 'example-org', name = 'repository'] = fullName.split('/');
      const tree = new Map<string, string>();
      for (const [path, text] of Object.entries(files)) {
        const bytes = Buffer.from(text);
        const sha = sha1(
          Buffer.concat([Buffer.from(`blob ${String(bytes.length)}\0`), bytes]),
        );
        blobs.set(sha, bytes);
        tree.set(path, sha);
      }
      const baseCommit = storeCommit({
        tree: storeTree(tree),
        parent: null,
        message: 'Initial commit',
      });
      const repository: ServedRepository = {
        id,
        owner,
        name,
        defaultBranch: 'main',
        refs: new Map([['main', baseCommit]]),
        pulls: [],
      };
      repositories.set(id, repository);
      return { repository, baseCommit };
    },
    push(repositoryId, branch, message) {
      const repository = repositories.get(repositoryId);
      const head = repository?.refs.get(branch);
      if (repository === undefined || head === undefined)
        throw new Error(`nothing to push on: ${branch}`);
      const parent = commits.get(head);
      if (parent === undefined) throw new Error(`no commit ${head}`);
      const sha = storeCommit({ tree: parent.tree, parent: head, message });
      repository.refs.set(branch, sha);
      return sha;
    },
    filesAt(commit) {
      const found = commits.get(commit);
      const files = found === undefined ? undefined : trees.get(found.tree);
      if (files === undefined) throw new Error(`no commit ${commit}`);
      return Object.fromEntries(
        [...files].map(([path, blob]) => [
          path,
          blobs.get(blob)?.toString('utf8') ?? '',
        ]),
      );
    },
    writes() {
      return received.filter(
        (one) =>
          one.method !== 'GET' && !one.path.startsWith('/app/installations/'),
      );
    },
    close() {
      return new Promise<void>((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      });
    },
  };
  return server;
}
