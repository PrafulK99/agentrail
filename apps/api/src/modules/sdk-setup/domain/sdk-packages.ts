import type {
  SdkSetupSdkPackage,
  SdkSetupServiceKind,
  SdkSetupServiceRuntime,
} from '@agentrail/contracts';
import semver from 'semver';

/**
 * Which Agentrail SDK each service gets, at which version, and what its
 * receiver must run to read a command-line tool's mark. Pure.
 */

/** The JavaScript packages the instruction pack installs, all at one version. */
export const JAVASCRIPT_SDK_VERSION = '0.5.1';

/**
 * A JavaScript service's SDK by its kind. Go and Python have one SDK each,
 * for servers only, and a guide instead of a pull request in this version.
 */
const JAVASCRIPT_PACKAGES = {
  edge: 'agentrail-edge',
  browser: 'agentrail-browser',
  server: 'agentrail-node',
  cli: 'agentrail-cli-sdk',
} as const satisfies Record<SdkSetupServiceKind, SdkSetupSdkPackage>;

/** The guide a Go or Python service is pointed to. */
const GUIDES = {
  go: 'https://www.agentrail.co/docs/guides/journeys-go',
  python: 'https://www.agentrail.co/docs/guides/journeys-python',
} as const;

export type PlannedSdk =
  /** A pull request installs it, at the pack's version. */
  | {
      readonly kind: 'pull_request';
      readonly sdk: SdkSetupSdkPackage;
      readonly version: string;
    }
  /** Its guide is linked; Agentrail opens no pull request for it yet. */
  | {
      readonly kind: 'guide';
      readonly sdk: SdkSetupSdkPackage;
      readonly guideUrl: string;
    };

export function sdkFor(
  kind: SdkSetupServiceKind,
  runtime: SdkSetupServiceRuntime,
): PlannedSdk {
  switch (runtime) {
    case 'javascript':
      return {
        kind: 'pull_request',
        sdk: JAVASCRIPT_PACKAGES[kind],
        version: JAVASCRIPT_SDK_VERSION,
      };
    case 'go':
      return { kind: 'guide', sdk: 'agentrail-go', guideUrl: GUIDES.go };
    case 'python':
      return {
        kind: 'guide',
        sdk: 'agentrail-python',
        guideUrl: GUIDES.python,
      };
  }
}

/**
 * What each SDK calls the name a service reports: `serviceName` for
 * `agentrail-node`, `service` for the edge and the browser package, `name`
 * for `agentrail-cli-sdk`.
 */
export function serviceNameOption(
  sdk: SdkSetupSdkPackage,
): 'serviceName' | 'service' | 'name' {
  switch (sdk) {
    case 'agentrail-node':
    case 'agentrail-go':
    case 'agentrail-python':
      return 'serviceName';
    case 'agentrail-edge':
    case 'agentrail-browser':
      return 'service';
    case 'agentrail-cli-sdk':
      return 'name';
  }
}

/** The SDKs a command-line tool's requests can reach: a server's or an edge's. */
export type ReceiverSdk =
  'agentrail-node' | 'agentrail-edge' | 'agentrail-go' | 'agentrail-python';

export function isReceiverSdk(sdk: SdkSetupSdkPackage): sdk is ReceiverSdk {
  return Object.hasOwn(RECEIVER_MINIMUMS, sdk);
}

/**
 * The lowest SDK a command-line tool's receiver must run to read its
 * `x-agentrail-cli` mark (the public CLI journeys guide): the
 * edge and Node at 0.4.0, Go at v0.4.0, Python at 0.3.0.
 */
const RECEIVER_MINIMUMS: Record<ReceiverSdk, string> = {
  'agentrail-node': '0.4.0',
  'agentrail-edge': '0.4.0',
  'agentrail-go': '0.4.0',
  'agentrail-python': '0.3.0',
};

/** How a minimum is written for the receiver's language: Go's carry a `v`. */
export function receiverMinimumLabel(sdk: ReceiverSdk): string {
  const minimum = RECEIVER_MINIMUMS[sdk];
  return sdk === 'agentrail-go' ? `v${minimum}` : minimum;
}

/**
 * The lowest version a PEP 440 specifier (`>=0.3,<1`, `~=0.4.0`, `==0.4.1`)
 * or a Poetry constraint (`^0.4.0`, `~0.4`) allows, as semver; null when no clause bounds it from below (`<1`,
 * `!=0.2`, none at all) or a version is not one semver can coerce.
 * `>X` and `>=X` both bound it at X: only whether X reaches the minimum
 * matters.
 */
function pythonLowest(specifier: string): string | null {
  const bounds: string[] = [];
  for (const clause of specifier.split(',')) {
    // PEP 440's lower bounds, and Poetry's `^` and `~`, which allow no
    // version below the one they name.
    const match = /^\s*(~=|===|==|>=|>|\^|~)\s*([^\s,]+)\s*$/u.exec(clause);
    if (match?.[2] === undefined) continue;
    const version = semver.coerce(match[2])?.version;
    if (version === undefined) return null;
    bounds.push(version);
  }
  return bounds.sort(semver.rcompare)[0] ?? null;
}

/** The lowest version an npm range or a Go version allows, as semver. */
function npmLowest(range: string): string | null {
  const version = range.trim().replace(/^v/u, '');
  return (
    semver.valid(version) ??
    (semver.validRange(version) === null
      ? null
      : (semver.minVersion(version)?.version ?? null))
  );
}

/**
 * Whether a range a receiver already declares can resolve below the
 * minimum, read from the lowest version it allows: an npm range
 * for the edge and Node, a Go version, or a PEP 440 specifier for Python.
 * A range that cannot be read (`workspace:*`, a Git address, a specifier
 * with no lower bound) is `unknown`: the pull request says the minimum
 * without claiming the receiver is below it.
 */
export function receiverBelowMinimum(
  sdk: ReceiverSdk,
  range: string,
): 'below' | 'meets' | 'unknown' {
  const minimum = RECEIVER_MINIMUMS[sdk];
  const lowest =
    sdk === 'agentrail-python' ? pythonLowest(range) : npmLowest(range);
  if (lowest === null) return 'unknown';
  return semver.lt(lowest, minimum) ? 'below' : 'meets';
}
