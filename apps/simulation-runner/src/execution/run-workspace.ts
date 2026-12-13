import { chmod, lstat, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { SimulationAssignment } from '@agentrail/contracts';

/**
 * The per-run directory on the host's disk, and the paths the containers see.
 * It is an ordinary directory on purpose: it outlives the containers, so a
 * run that crashes at minute twelve leaves everything it wrote sitting there
 * to be collected. A per-run cloud task with no disk of its own would have to
 * push every byte out as it was produced.
 */
export interface RunWorkspace {
  readonly root: string;
  /**
   * Read-only inside the agent's container: the prompt and the model, one per
   * file; `base-commit` when the run starts from a repository or an overlay;
   * `mcp.json` when the product's MCP server is preinstalled; `browser`, the
   * CDP endpoint, when the run has a browser.
   */
  readonly input: string;
  /**
   * The code, copied out of the repository's prepared image, or an empty
   * project when the run names no repository, with the workflow's overlay
   * over either.
   */
  readonly code: string;
  /**
   * The agent's home: the prepared image's, with whatever its setup command
   * installed there, or empty. Load-bearing: large tool results are
   * offloaded here.
   */
  readonly home: string;
  /** Empty at the start; the image fills `session/` before it exits. */
  readonly output: string;
  /**
   * The run's CA: written by the proxy container, which makes it, and
   * read-only in the agent's and the browser's (runtime LLD 5.2).
   */
  readonly ca: string;
  /** What the browser container records, when the run has a browser. */
  readonly browser: string;
}

export interface RunInput {
  readonly promptText: string;
  readonly model: string;
  /** Written as `/input/mcp.json`, the shape the agents' configs read. */
  readonly mcpConfig: SimulationAssignment['mcpConfig'];
}

export async function createRunWorkspace(
  runRoot: string,
  runId: string,
  input: RunInput,
): Promise<RunWorkspace> {
  const root = join(runRoot, runId);
  const workspace: RunWorkspace = {
    root,
    input: join(root, 'input'),
    code: join(root, 'workspace'),
    home: join(root, 'home'),
    output: join(root, 'output'),
    ca: join(root, 'ca'),
    browser: join(root, 'browser'),
  };

  // Only this process may traverse into the run root; the per-run directories
  // inside it are open because the containers write as other uids than the
  // one this process runs as -- the agent's and the browser's as 10001, the
  // proxy's as root -- and a runner that is not root cannot chown them.
  await mkdir(runRoot, { recursive: true, mode: 0o700 });
  await mkdir(workspace.input, { recursive: true, mode: 0o755 });
  const open = [
    workspace.code,
    workspace.home,
    workspace.output,
    workspace.ca,
    workspace.browser,
  ];
  await Promise.all(
    open.map((directory) => mkdir(directory, { recursive: true, mode: 0o777 })),
  );

  // `mkdir` applies the process umask to its mode, which on an ordinary host
  // strips the group and other write bits we just asked for.
  await Promise.all([
    chmod(workspace.input, 0o755),
    ...open.map((directory) => chmod(directory, 0o777)),
  ]);

  // Files rather than command-line arguments: a prompt has no size limit in
  // this product, arguments do, and an argument is visible in a process
  // listing on a shared host.
  await writeInput(workspace, 'prompt', input.promptText);
  await writeInput(workspace, 'model', input.model);
  if (input.mcpConfig !== undefined) {
    await writeInput(workspace, 'mcp.json', JSON.stringify(input.mcpConfig));
  }
  await createSeenSecretsFile(workspace);

  return workspace;
}

/**
 * The commit the code is at, for the image to diff the agent's changes
 * against. Written by the runner from what it knows -- the commit the
 * prepared image holds, or the overlay's commit made on top of it -- because
 * the agent can rewrite the repository's history, but not this file.
 */
export async function writeBaseCommit(
  workspace: RunWorkspace,
  commit: string,
): Promise<void> {
  await writeInput(workspace, 'base-commit', commit);
}

/**
 * The browser's CDP endpoint, at the browser container's run address: the
 * agent reaches it directly across the run network (runtime LLD 7.2).
 */
export async function writeBrowserEndpoint(
  workspace: RunWorkspace,
  address: string,
): Promise<string> {
  const endpoint = `http://${address}:${String(CDP_PORT)}`;
  await writeInput(workspace, 'browser', endpoint);
  return endpoint;
}

/**
 * The browser image this run used, in its `browser/` part, written once the
 * browser has stopped so nothing in the run could have changed it.
 */
export async function writeBrowserImageDigest(
  workspace: RunWorkspace,
  image: string,
): Promise<void> {
  // `wx`: the browser container writes this folder, so a link it left at
  // this name is refused rather than followed to a file on this host.
  await writeFile(join(workspace.browser, 'image-digest.txt'), `${image}\n`, {
    encoding: 'utf8',
    flag: 'wx',
  });
}

/**
 * The browser container's run-network address, in its `browser/` part, so
 * judging can tell the browser's page loads from the rest of what it fetched
 * (optimisation HLD, D6): each proxy line names the address that sent it.
 * Written once the browser has stopped, as the image digest is.
 */
export async function writeBrowserAddress(
  workspace: RunWorkspace,
  address: string,
): Promise<void> {
  await writeFile(join(workspace.browser, 'address.txt'), `${address}\n`, {
    encoding: 'utf8',
    flag: 'wx',
  });
}

/**
 * Whether the browser's recorder named a capture it could not take, in
 * `browser/recording-errors.log`, as the agent image's collection-errors.log
 * names a file it could not copy. The browser container writes this folder,
 * so the file is looked at, never followed: anything there but a regular
 * file counts as a failure.
 */
export async function browserRecordingFailed(
  workspace: RunWorkspace,
): Promise<boolean> {
  try {
    const found = await lstat(join(workspace.browser, 'recording-errors.log'));
    return !found.isFile() || found.size > 0;
  } catch (error: unknown) {
    // No file: every capture was taken.
    if (isMissing(error)) return false;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

/** Where the browser container's CDP proxy serves its one endpoint. */
const CDP_PORT = 9222;

/** Where the proxy container reads its rules (`addon.py`). */
export const PROXY_RULES_PATH = '/run/argus/proxy-rules.json';

/**
 * A test side's proxy rules, beside the run's folders rather than in any of
 * them: only the proxy container mounts this file. Rules hold whole pages,
 * which can pass the 128 KiB limit of one environment string.
 */
export async function writeProxyRules(
  workspace: RunWorkspace,
  rules: SimulationAssignment['proxy']['rules'],
): Promise<string> {
  const path = join(workspace.root, 'proxy-rules.json');
  await writeFile(path, JSON.stringify(rules), {
    encoding: 'utf8',
    mode: 0o644,
  });
  await chmod(path, 0o644);
  return path;
}

/** Where the proxy container appends each credential it sees (`addon.py`). */
export const SEEN_SECRETS_PATH = '/run/argus/seen-secrets.jsonl';

/**
 * The credentials the run's proxy saw sent, beside the run's folders rather
 * than in any of them: only the proxy container mounts this file, and it is
 * never stored. The runner reads it to mask each value in the record.
 */
export function seenSecretsFile(workspace: RunWorkspace): string {
  return join(workspace.root, 'seen-secrets.jsonl');
}

/**
 * The seen-secrets file, empty, with the run's folders: Docker would make a
 * directory at a mount point whose source is missing, and the record writer
 * reads it whatever the proxy saw. Emptied if a run root
 * of the same name was left behind, as the rules file is overwritten. Open to every uid, as
 * the run's folders are, for the proxy's root; the run root, which only this
 * process may traverse, keeps it from anyone else on the host.
 */
async function createSeenSecretsFile(workspace: RunWorkspace): Promise<void> {
  const path = seenSecretsFile(workspace);
  await writeFile(path, '', { encoding: 'utf8', mode: 0o666 });
  await chmod(path, 0o666);
}

// Explicit modes, because a hardened host umask would otherwise leave these
// unreadable by the agent -- and the entrypoint would then launch with an
// empty model and a failed redirect, which reads as the agent failing.
async function writeInput(
  workspace: RunWorkspace,
  name: string,
  text: string,
): Promise<void> {
  const path = join(workspace.input, name);
  await writeFile(path, text, { encoding: 'utf8', mode: 0o644 });
  await chmod(path, 0o644);
}
