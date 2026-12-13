import type { IpLocation } from '@agentrail/capture-schema';

/** Resolves a client address while it is still available, before hashing. */
export type IpLocationLookup = (address: string) => Promise<IpLocation | null>;
