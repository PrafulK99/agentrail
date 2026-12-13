import type { Observation } from '@agentrail/readiness-contracts';
import { z } from 'zod';

/**
 * Scan evidence stored before the readiness wire names moved from the
 * product's internal name to `agentrail-*`: the collector's own
 * coverage notes, the DNS query identity and the pinned browser profile. The
 * readiness contracts and the engine know only the new names, and they are
 * open source, so the old names are read here, in the hosted product, and
 * nowhere else: every observation read back from storage passes through
 * `currentObservation` before its schema. Nothing stored is rewritten, so a
 * stored capture keeps its bytes and scores as it did when it was made.
 *
 * Read forever: a scan stored with an old name stays readable as long as it
 * is kept.
 */
const RENAMED_HEADERS: ReadonlyMap<string, string> = new Map([
  ['x-argus-metadata-coverage', 'x-agentrail-metadata-coverage'],
  ['x-argus-link-coverage', 'x-agentrail-link-coverage'],
  ['x-argus-challenge-coverage', 'x-agentrail-challenge-coverage'],
  ['x-argus-payment-coverage', 'x-agentrail-payment-coverage'],
]);
const STORED_DNS_PREFIX = 'argus-dns:v1:';
const DNS_PREFIX = 'agentrail-dns:v1:';
const RENAMED_BROWSER_PROFILES: ReadonlyMap<string, string> = new Map([
  [
    'argus-cft-153.0.8010.36-linux64-v1',
    'agentrail-cft-153.0.8010.36-linux64-v1',
  ],
  ['argus-browser-direct-v1', 'agentrail-browser-direct-v1'],
]);

const storedHeaderSchema = z.looseObject({ name: z.string() });
const storedObservationSchema = z.looseObject({
  kind: z.string(),
  resourceId: z.string(),
  requestedUrl: z.string(),
  finalUrl: z.string(),
  response: z.looseObject({ headers: z.array(storedHeaderSchema) }),
  payload: z.unknown(),
});
const storedBrowserPayloadSchema = z.looseObject({
  profile: z.string(),
  representationProfile: z.string(),
});

const renamedProfile = (value: string) =>
  RENAMED_BROWSER_PROFILES.get(value) ?? value;
const renamedDnsIdentity = (value: string) =>
  value.startsWith(STORED_DNS_PREFIX)
    ? DNS_PREFIX + value.slice(STORED_DNS_PREFIX.length)
    : value;
/** A browser record's identity names the profile it was rendered with. */
const renamedBrowserIdentity = (
  identity: string,
  names: ReadonlyMap<string, string>,
) =>
  [...names].reduce(
    (renamed, [from, to]) =>
      renamed.replace(JSON.stringify(from), JSON.stringify(to)),
    identity,
  );

/**
 * A resource id as the current engine names it. A scan scored before the
 * rename stored its DNS and browser findings under the old identities; read
 * through this, the same DNS query or page read in a later scan is the same
 * resource. Every other id is returned as it is.
 */
export function currentResourceId(resourceId: string): string {
  return renamedBrowserIdentity(
    renamedDnsIdentity(resourceId),
    RENAMED_BROWSER_PROFILES,
  );
}

/**
 * One stored observation with its old wire names read as the new ones, ready
 * for `agentReadinessObservationSchema`. A record that is not an observation
 * at all is refused here, as the schema would refuse it.
 */
export function currentObservation(stored: unknown): unknown {
  const observation = storedObservationSchema.parse(stored);
  const response = {
    ...observation.response,
    headers: observation.response.headers.map((header) => {
      const renamed = RENAMED_HEADERS.get(header.name.toLowerCase());
      return renamed === undefined ? header : { ...header, name: renamed };
    }),
  };
  if (observation.kind === 'dns')
    return {
      ...observation,
      response,
      resourceId: renamedDnsIdentity(observation.resourceId),
      requestedUrl: renamedDnsIdentity(observation.requestedUrl),
      finalUrl: renamedDnsIdentity(observation.finalUrl),
    };
  if (observation.kind !== 'browser') return { ...observation, response };
  // A browser record whose payload names no profile has nothing to rename;
  // the engine judges that payload as it is.
  const payload = storedBrowserPayloadSchema.safeParse(observation.payload);
  if (!payload.success) return { ...observation, response };
  return {
    ...observation,
    response,
    resourceId: currentResourceId(observation.resourceId),
    payload: {
      ...payload.data,
      profile: renamedProfile(payload.data.profile),
      representationProfile: renamedProfile(payload.data.representationProfile),
    },
  };
}

const invert = (names: ReadonlyMap<string, string>) =>
  new Map([...names].map(([stored, current]) => [current, stored]));
const LEGACY_HEADERS = invert(RENAMED_HEADERS);
const LEGACY_BROWSER_PROFILES = invert(RENAMED_BROWSER_PROFILES);
const legacyDnsIdentity = (value: string) =>
  value.startsWith(DNS_PREFIX)
    ? STORED_DNS_PREFIX + value.slice(DNS_PREFIX.length)
    : value;

/**
 * One observation with the current wire names written as the old ones: the
 * exact inverse of `currentObservation`. The hosted collector writes its
 * evidence through this until every reader of stored evidence (the API, and
 * any API it can be rolled back to) reads the new names.
 *
 * Why: the deploy workflow ships the collector before the API, and an API
 * from before the rename refuses a DNS record under the new identity and
 * scores a browser record under the new profile as unread. Remove it, and
 * this function, in the release after the one that ships
 * `currentObservation` is live in production.
 */
export function legacyWireObservation(observation: Observation): Observation {
  const response = {
    ...observation.response,
    headers: observation.response.headers.map((header) => {
      const legacy = LEGACY_HEADERS.get(header.name.toLowerCase());
      return legacy === undefined ? header : { ...header, name: legacy };
    }),
  };
  if (observation.kind === 'dns')
    return {
      ...observation,
      response,
      resourceId: legacyDnsIdentity(observation.resourceId),
      requestedUrl: legacyDnsIdentity(observation.requestedUrl),
      finalUrl: legacyDnsIdentity(observation.finalUrl),
    };
  if (observation.kind !== 'browser') return { ...observation, response };
  const payload = storedBrowserPayloadSchema.safeParse(observation.payload);
  if (!payload.success) return { ...observation, response };
  const legacyProfile = (value: string) =>
    LEGACY_BROWSER_PROFILES.get(value) ?? value;
  return {
    ...observation,
    response,
    resourceId: renamedBrowserIdentity(
      observation.resourceId,
      LEGACY_BROWSER_PROFILES,
    ),
    payload: {
      ...payload.data,
      profile: legacyProfile(payload.data.profile),
      representationProfile: legacyProfile(payload.data.representationProfile),
    },
  };
}
