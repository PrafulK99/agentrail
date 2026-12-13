import {
  createFilesystemBlobStore,
  type FilesystemBlobStoreConfiguration,
} from './backends/filesystem.js';
import {
  createS3CompatibleBlobStoreFromTransport,
  type S3CompatibleTransport,
} from './backends/s3-compatible.js';
import {
  storageProfileId,
  type BlobStore,
  type DeletableBlobStore,
  type StorageProfileId,
} from './domain.js';
import { BlobStoreConfigurationError } from './errors.js';

export interface S3CompatibleCredential {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly expiration?: Date;
}

export type S3CompatibleCredentialProvider =
  () => Promise<S3CompatibleCredential>;

export type BlobStoreConfiguration =
  | ({ readonly backend: 'filesystem' } & FilesystemBlobStoreConfiguration)
  | {
      readonly backend: 's3-compatible';
      readonly profileId: StorageProfileId;
      readonly bucket: string;
      readonly region: string;
      readonly endpoint?: URL;
      readonly forcePathStyle?: boolean;
      /**
       * Absent: the AWS SDK finds its own credentials -- a task role on ECS,
       * an instance role on EC2 -- so a deployment configures no key.
       */
      readonly credentialProvider?: S3CompatibleCredentialProvider;
    };

export type S3CompatibleBlobStoreConfiguration = Extract<
  BlobStoreConfiguration,
  { readonly backend: 's3-compatible' }
>;

/**
 * The backends a deployment adds to the folder store, which is always here.
 * An `s3-compatible` store speaks through a transport this package does not
 * ship: Core holds no S3 SDK, and the hosted product passes its AWS transport.
 */
export interface BlobBackends {
  readonly s3Compatible?: (
    configuration: S3CompatibleBlobStoreConfiguration,
  ) => S3CompatibleTransport;
}

/** An S3 store can also delete; the folder store cannot. */
export async function createBlobStore(
  configuration: S3CompatibleBlobStoreConfiguration,
  backends: BlobBackends,
): Promise<DeletableBlobStore>;
export async function createBlobStore(
  configuration: BlobStoreConfiguration,
  backends?: BlobBackends,
): Promise<BlobStore>;
export async function createBlobStore(
  configuration: BlobStoreConfiguration,
  backends: BlobBackends = {},
): Promise<BlobStore> {
  switch (configuration.backend) {
    case 'filesystem':
      return createFilesystemBlobStore(configuration);
    case 's3-compatible': {
      if (backends.s3Compatible === undefined)
        throw new BlobStoreConfigurationError(
          'backend',
          'An s3-compatible blob store needs an S3 transport, and this process was given none',
        );
      return createS3CompatibleBlobStoreFromTransport({
        profileId: configuration.profileId,
        transport: backends.s3Compatible(configuration),
      });
    }
  }
}

export { storageProfileId };
