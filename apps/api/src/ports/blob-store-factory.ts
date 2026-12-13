import {
  createBlobStore,
  type BlobStoreConfiguration,
} from '@agentrail/blob-storage/construction';
import type { BlobStore } from '@agentrail/blob-storage';

export type BlobStoreFactory = (
  configuration: BlobStoreConfiguration,
) => Promise<BlobStore>;

/** The worker receives a trusted composition module URL across the thread boundary. */
export async function openThreadBlobStore(
  configuration: BlobStoreConfiguration,
  factoryModule: string | undefined,
): Promise<BlobStore> {
  if (factoryModule === undefined) return createBlobStore(configuration);
  const { createBlobStore: open } = (await import(factoryModule)) as {
    createBlobStore: BlobStoreFactory;
  };
  return open(configuration);
}
