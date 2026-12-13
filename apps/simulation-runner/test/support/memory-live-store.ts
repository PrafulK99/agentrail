import {
  storageProfileId,
  type BlobBody,
  type BlobWriter,
} from '@agentrail/blob-storage';

import { openLiveLog, type LiveLog } from '../../src/record/live-log.js';

/** A store that keeps what is written, by key, as text. */
export interface MemoryLiveStore extends BlobWriter {
  readonly files: Map<string, string>;
  /** Makes the next `count` writes fail, as a store that is away would. */
  failNext(count: number): void;
}

export function memoryLiveStore(): MemoryLiveStore {
  const files = new Map<string, string>();
  let failures = 0;
  return {
    files,
    failNext: (count) => {
      failures = count;
    },
    create: async (input) => {
      const text = await collect(input.body);
      if (failures > 0) {
        failures -= 1;
        throw new Error('the store is away');
      }
      files.set(input.blobKey, text);
      return {
        locator: {
          storageProfileId: storageProfileId('test'),
          blobKey: input.blobKey,
        },
        integrity: input.integrity,
        verification: {
          state: 'backend_read_back_verified',
          integrity: input.integrity,
        },
      };
    },
  };
}

/**
 * The real live log over a memory store, writing only when flushed or
 * finished: the interval is longer than any test.
 */
export function liveLogIn(store: BlobWriter): (prefix: string) => LiveLog {
  return (prefix) =>
    openLiveLog({
      store,
      prefix,
      intervalMs: 3_600_000,
      minuteMs: 60_000,
      now: () => 0,
      onProblem: (error) => {
        throw error;
      },
    });
}

async function collect(body: BlobBody): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}
