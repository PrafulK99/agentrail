import { createHash } from 'node:crypto';

import type { ConnectedAppAuthRecordKind } from '@agentrail/db';
import { errors, type Adapter, type AdapterPayload } from 'oidc-provider';

import type { ConnectedAppAuthRecordStore } from '../../ports/connected-app-auth-server.js';

/**
 * The library's storage, over `connected_app_auth_records`.
 *
 * - Every id is stored only as its SHA-256. For an access token, a refresh
 *   token or an authorization code the id is the credential itself, so its
 *   `jti` is taken out of the payload and put back on reading. A device
 *   record and a session keep theirs: the library finds them by the user code
 *   or the session's uid and must save them again by id. A device record lives
 *   ten minutes, and a session here never holds a sign-in past its request.
 * - A record the library gives no lifetime is a self-registered client: it
 *   gets 90 days, renewed while it is used.
 * - A model this server never issues (a registration access token, for one)
 *   holds no records: a request can look one up, and finds nothing.
 */

const KINDS: Readonly<Record<string, ConnectedAppAuthRecordKind>> = {
  Session: 'session',
  Interaction: 'interaction',
  Grant: 'grant',
  AuthorizationCode: 'authorization_code',
  DeviceCode: 'device_code',
  AccessToken: 'access_token',
  RefreshToken: 'refresh_token',
  Client: 'client',
  ReplayDetection: 'replay_detection',
};

export const CLIENT_LIFETIME_SECONDS = 90 * 24 * 60 * 60;

/** The kinds whose id is a bearer credential, and is never stored. */
const CREDENTIAL_KINDS: ReadonlySet<ConnectedAppAuthRecordKind> = new Set([
  'access_token',
  'refresh_token',
  'authorization_code',
]);

/** A write of a record this server never issues: its configuration changed. */
export class UnsupportedRecordModelError extends Error {
  override readonly name = 'UnsupportedRecordModelError';
  constructor(model: string) {
    super(
      `The sign-in server tried to store a ${model}, which its table has no kind for`,
    );
  }
}

/** A record the library gave no lifetime, which only a client may be. */
export class MissingRecordLifetimeError extends Error {
  override readonly name = 'MissingRecordLifetimeError';
  constructor(kind: ConnectedAppAuthRecordKind) {
    super(`The sign-in server stored a ${kind} with no lifetime`);
  }
}

export function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function stringField(
  payload: AdapterPayload,
  key: 'grantId' | 'uid' | 'userCode',
) {
  const value = payload[key];
  return typeof value === 'string' ? value : null;
}

/** The adapter class the library constructs once per model. */
export function storageAdapter(
  store: ConnectedAppAuthRecordStore,
  now: () => Date,
): new (name: string) => Adapter {
  return class Storage implements Adapter {
    readonly #model: string;
    readonly #kind: ConnectedAppAuthRecordKind | undefined;

    constructor(name: string) {
      this.#model = name;
      this.#kind = KINDS[name];
    }

    #writable(): ConnectedAppAuthRecordKind {
      if (this.#kind === undefined) {
        throw new UnsupportedRecordModelError(this.#model);
      }
      return this.#kind;
    }

    async upsert(
      id: string,
      payload: AdapterPayload,
      expiresIn?: number,
    ): Promise<void> {
      const kind = this.#writable();
      const { jti, ...rest } = payload;
      // A grant revokes as its own: everything issued under it carries its id.
      const grantId = kind === 'grant' ? id : stringField(payload, 'grantId');
      const lifetime =
        expiresIn ?? (kind === 'client' ? CLIENT_LIFETIME_SECONDS : undefined);
      if (lifetime === undefined) throw new MissingRecordLifetimeError(kind);
      await store.upsert({
        kind,
        idHash: sha256(id),
        payload: CREDENTIAL_KINDS.has(kind) && jti === id ? rest : payload,
        grantId,
        sessionUid: kind === 'session' ? stringField(payload, 'uid') : null,
        userCode:
          kind === 'device_code' ? stringField(payload, 'userCode') : null,
        expiresAt: new Date(now().getTime() + lifetime * 1_000),
      });
    }

    async find(id: string): Promise<AdapterPayload | undefined> {
      if (this.#kind === undefined) return undefined;
      const record = await store.find(this.#kind, sha256(id));
      return record && this.#payloadOf(record, id);
    }

    async findByUid(uid: string): Promise<AdapterPayload | undefined> {
      if (this.#kind !== 'session') return undefined;
      const record = await store.findSessionByUid(uid);
      return record && this.#payloadOf(record);
    }

    async findByUserCode(
      userCode: string,
    ): Promise<AdapterPayload | undefined> {
      if (this.#kind !== 'device_code') return undefined;
      const record = await store.findDeviceByUserCode(userCode);
      return record && this.#payloadOf(record);
    }

    async consume(id: string): Promise<void> {
      const consumed = await store.consume(this.#writable(), sha256(id));
      // The second of two uses at once: the library read it unused, so this
      // is where it learns otherwise, and the client hears invalid_grant
      // (RFC 6749 §5.2), as for any used code or token.
      if (!consumed) throw new errors.InvalidGrant('grant request is invalid');
    }

    async destroy(id: string): Promise<void> {
      if (this.#kind === undefined) return;
      await store.destroy(this.#kind, sha256(id));
    }

    async revokeByGrantId(grantId: string): Promise<void> {
      await store.destroyGrant(grantId);
    }

    #payloadOf(
      record: { payload: Record<string, unknown>; consumedAt: Date | null },
      id?: string,
    ): AdapterPayload {
      const payload: AdapterPayload = { ...record.payload };
      // Put back what upsert took out: the id of a record whose id is its
      // token, only ever known from the value it was asked for.
      if (id !== undefined && payload.jti === undefined) payload.jti = id;
      if (record.consumedAt !== null) {
        payload.consumed = Math.floor(record.consumedAt.getTime() / 1_000);
      }
      return payload;
    }
  };
}
