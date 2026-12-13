import { fileURLToPath } from 'node:url';
import ipaddr from 'ipaddr.js';
import { open, type CityResponse } from 'maxmind';
import { ipLocationSchema } from '@agentrail/capture-schema';

import type { IpLocationLookup } from '../ports/ip-location.js';

/**
 * Where the build bakes the offline DB-IP City database, beside OpenASN.
 * The same path from `src/adapters/` under tsx and from `dist/adapters/` once
 * compiled, regardless of the process working directory.
 */
const DEFAULT_DBIP_DATABASE_PATH = fileURLToPath(
  new URL('../../dist/data/dbip-city.mmdb', import.meta.url),
);

/** One local reader per API process. No client IP is sent to a lookup service. */
export function createIpLocationLookup(
  databasePath = DEFAULT_DBIP_DATABASE_PATH,
  now: () => Date = () => new Date(),
): IpLocationLookup {
  let database: ReturnType<typeof open<CityResponse>> | undefined;
  return async (address) => {
    if (!ipaddr.isValid(address)) return null;
    const parsed = ipaddr.process(address);
    if (parsed.range() !== 'unicast') return null;
    database ??= open<CityResponse>(databasePath, { cache: { max: 1000 } });
    const record = (await database).get(parsed.toString());
    if (record === null) return null;
    const country = record.country?.iso_code ?? null;
    const region = record.subdivisions?.[0]?.names.en ?? null;
    const city = record.city?.names.en ?? null;
    if (country === null && region === null && city === null) return null;
    return ipLocationSchema.parse({
      country,
      region,
      city,
      source: 'dbip',
      observedAt: now().toISOString(),
    });
  };
}
