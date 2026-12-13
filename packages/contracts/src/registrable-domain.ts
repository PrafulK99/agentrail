// The registrable-domain rule lives in @agentrail/readiness-contracts; this
// subpath keeps `@agentrail/contracts/registrable-domain`, off the root barrel so
// the public suffix list never reaches a bundle that imports `@agentrail/contracts`.
export * from '@agentrail/readiness-contracts/registrable-domain';
