import type { DatabaseRuntime } from '@agentrail/db';

import type { ConnectedAppAuthRecordStore } from '../../ports/connected-app-auth-server.js';
import {
  consumeRecord,
  deleteRecord,
  deleteRecordsOfGrant,
  findLiveDeviceByUserCode,
  findLiveRecord,
  findLiveSessionByUid,
  recordDevicePoll,
  renewClientRecord,
  upsertRecord,
} from './record-repository.js';

const DAY_MS = 24 * 60 * 60_000;
/** A self-registered client lives 90 days from its last use. */
const CLIENT_LIFETIME_MS = 90 * DAY_MS;
/** Renewed once fewer days than this are left, not on every request. */
const CLIENT_RENEWAL_MS = 45 * DAY_MS;
/** RFC 8628 §3.2 and §3.5: five seconds, and five more on each `slow_down`. */
const POLL_INTERVAL_SECONDS = 5;

/** The library's storage, over the database each call is given. */
export function createRecordStore(
  db: DatabaseRuntime['db'],
  now: () => Date,
): ConnectedAppAuthRecordStore {
  return {
    upsert: (record) => upsertRecord(db, record),
    find: (kind, idHash) => findLiveRecord(db, { kind, idHash, now: now() }),
    findSessionByUid: (uid) => findLiveSessionByUid(db, { uid, now: now() }),
    findDeviceByUserCode: (userCode) =>
      findLiveDeviceByUserCode(db, { userCode, now: now() }),
    consume: (kind, idHash) => consumeRecord(db, { kind, idHash, now: now() }),
    destroy: (kind, idHash) => deleteRecord(db, { kind, idHash }),
    destroyGrant: (grantId) => deleteRecordsOfGrant(db, grantId),
    renewClient: (idHash) => {
      const at = now().getTime();
      return renewClientRecord(db, {
        idHash,
        expiresAt: new Date(at + CLIENT_LIFETIME_MS),
        renewBefore: new Date(at + CLIENT_RENEWAL_MS),
      });
    },
    recordDevicePoll: (idHash) =>
      recordDevicePoll(db, {
        idHash,
        now: now(),
        intervalSeconds: POLL_INTERVAL_SECONDS,
        step: POLL_INTERVAL_SECONDS,
      }),
  };
}
