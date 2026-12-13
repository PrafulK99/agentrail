/**
 * The oldest `agentrail` CLI the MCP server serves. Raise it in the
 * same pull request as the server change an older CLI cannot work with, and
 * say why there.
 */
export const MINIMUM_CLI_VERSION = '0.1.0-dev.1';

/** Every MCP request the CLI sends names it: `agentrail-cli/0.1.0-dev.1`. */
const CLI_USER_AGENT = /^agentrail-cli\/(\S+)/u;

/** Whether a request's user agent names the `agentrail` CLI. */
export function isAgentrailCli(userAgent: string | undefined): boolean {
  return userAgent !== undefined && CLI_USER_AGENT.test(userAgent);
}

/**
 * Semantic versions as the CLI is released: `1.2.3` or `1.2.3-dev.4`. A
 * release outranks its pre-releases; pre-release parts compare one by one,
 * numbers numerically. Undefined for anything that is not one.
 */
function parse(version: string) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/u.exec(version);
  if (!match) return undefined;
  const [, major, minor, patch, pre] = match;
  return {
    core: [Number(major), Number(minor), Number(patch)],
    pre: pre === undefined ? [] : pre.split('.'),
  };
}

function compareIdentifiers(left: string, right: string): number {
  const leftIsNumber = /^\d+$/u.test(left);
  const rightIsNumber = /^\d+$/u.test(right);
  if (leftIsNumber && rightIsNumber) return Number(left) - Number(right);
  if (leftIsNumber) return -1;
  if (rightIsNumber) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Negative when `left` is older than `right`, zero when equal. */
function compareVersions(
  left: { core: number[]; pre: string[] },
  right: { core: number[]; pre: string[] },
): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = (left.core[index] ?? 0) - (right.core[index] ?? 0);
    if (difference !== 0) return difference;
  }
  if (left.pre.length === 0 || right.pre.length === 0) {
    return right.pre.length - left.pre.length;
  }
  const length = Math.max(left.pre.length, right.pre.length);
  for (let index = 0; index < length; index += 1) {
    const [a, b] = [left.pre[index], right.pre[index]];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const difference = compareIdentifiers(a, b);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * The refusal for a request from a CLI older than the minimum, naming the
 * command that updates it; undefined for anything else, including every
 * other MCP host and a CLI whose version cannot be read.
 */
export function outdatedCliRefusal(
  userAgent: string | undefined,
  minimum: string = MINIMUM_CLI_VERSION,
): string | undefined {
  const version =
    userAgent === undefined ? undefined : CLI_USER_AGENT.exec(userAgent)?.[1];
  const sent = version === undefined ? undefined : parse(version);
  const oldest = parse(minimum);
  if (!sent || !oldest || compareVersions(sent, oldest) >= 0) return undefined;
  // The tag that reaches the minimum: a pre-release minimum is only on
  // `next`; a released one is on `latest`, whatever the refused CLI was.
  const channel = oldest.pre.length > 0 ? 'next' : 'latest';
  return `agentrail-cli ${String(version)} is older than ${minimum}, the oldest version Agentrail accepts. Update it: npm install -g agentrail-cli@${channel}`;
}
