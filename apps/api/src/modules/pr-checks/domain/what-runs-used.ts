/**
 * What a recorded run used of a repository's surfaces. Pure:
 * the steps are judging's own, from the run's record (`loadRecord`).
 *
 * - **Package:** the run installed the package from npm.
 * - **MCP server:** an `mcp_call` to a server the vault names.
 * - **Docs:** a request or browser step to a page under the docs host.
 */
import type { RecordStep } from '../../simulation-judging/workflow-evaluation.js';
import {
  NPM_REGISTRY_HOST,
  npmMetadataPath,
  YARN_REGISTRY_HOST,
} from './npm-metadata.js';

/**
 * A `package_install` of the package from npm, or a GET of its npm
 * metadata. The path compares without case: npm encodes a scoped name's
 * slash as `%2f`, and other clients may send `%2F`.
 */
export function installedPackage(
  steps: readonly RecordStep[],
  packageName: string,
): boolean {
  const name = packageName.toLowerCase();
  const metadataPath = npmMetadataPath(name);
  return steps.some(
    (step) =>
      (step.kind === 'package_install' &&
        step.registry === 'npm' &&
        step.package.toLowerCase() === name) ||
      (step.kind === 'request' &&
        step.method === 'GET' &&
        (step.host === NPM_REGISTRY_HOST || step.host === YARN_REGISTRY_HOST) &&
        step.path.toLowerCase() === metadataPath),
  );
}

/** An `mcp_call` to any tool on one of the server's names. */
export function calledServer(
  steps: readonly RecordStep[],
  names: readonly string[],
): boolean {
  const known = new Set(names);
  return steps.some(
    (step) => step.kind === 'mcp_call' && known.has(step.server),
  );
}

/**
 * The docs pages the run read: GET requests and browser steps on the docs
 * host under its path scope, as `https://<host><path>`, each once, in the
 * order first read.
 */
export function docsPagesRead(
  steps: readonly RecordStep[],
  docs: { readonly host: string; readonly path?: string },
): string[] {
  const host = docs.host.toLowerCase();
  const pages = steps.flatMap((step) => {
    const read =
      (step.kind === 'request' && step.method === 'GET') ||
      step.kind === 'browser';
    return read && step.host === host && pathWithin(step.path, docs.path)
      ? [`https://${host}${step.path}`]
      : [];
  });
  return [...new Set(pages)];
}

// "/docs" contains "/docs" and "/docs/send", not "/docsx"; no scope is the whole host.
function pathWithin(path: string, scope: string | undefined): boolean {
  if (scope === undefined) return true;
  const prefix = scope.endsWith('/') ? scope : `${scope}/`;
  return path === scope || path.startsWith(prefix);
}
