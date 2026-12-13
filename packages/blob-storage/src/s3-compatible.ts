// What an S3 transport implements, for a package that supplies one: the protocol store over a transport, and
// the integrity reader a transport applies to what the bucket recorded. No
// S3 SDK is imported here.
export {
  createS3CompatibleBlobStoreFromTransport,
  type S3CompatibleTransport,
  type S3TransportObject,
} from './backends/s3-compatible.js';
export { storedIntegrity } from './internal/integrity.js';
