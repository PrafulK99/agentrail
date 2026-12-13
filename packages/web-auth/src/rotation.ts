import { createHash } from 'node:crypto';
import { LRUCache } from 'lru-cache';

export interface RotationCredentials {
  refreshToken: string;
  csrfToken: string;
}

interface RotationResult {
  sealedSession: string;
  organizationId: string | null;
}

type RotateSession<Credentials extends RotationCredentials> = (
  credentials: Credentials,
  organizationId?: string,
) => Promise<RotationResult>;

interface RotationState {
  latest?: RotationResult;
  pending?: Promise<RotationResult>;
}

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export class RotationCoordinator<Credentials extends RotationCredentials> {
  private readonly recent = new LRUCache<string, RotationState>({
    max: 1024,
    ttl: 8000,
    ttlAutopurge: true,
  });

  private readonly active = new Map<
    string,
    { state: RotationState; operations: number }
  >();

  private retain(key: string, state: RotationState) {
    const entry = this.active.get(key) ?? { state, operations: 0 };
    entry.operations++;
    this.active.set(key, entry);
    return () => {
      entry.operations--;
      if (entry.operations === 0) this.active.delete(key);
    };
  }

  constructor(
    private readonly unseal: (sealed: string) => Promise<Credentials>,
  ) {}

  private async waitForCurrent(
    state: RotationState,
    pending: Promise<RotationResult>,
  ): Promise<RotationResult> {
    let result = await pending;
    while (state.pending && state.pending !== pending) {
      pending = state.pending;
      result = await pending;
    }
    return result;
  }

  rotate(
    credentials: Credentials,
    rotateSession: RotateSession<Credentials>,
    organizationId?: string,
  ): Promise<RotationResult> {
    const key = tokenHash(credentials.refreshToken);
    const state = this.active.get(key)?.state ?? this.recent.get(key) ?? {};
    if (organizationId === undefined) {
      if (state.pending) return this.waitForCurrent(state, state.pending);
      if (state.latest) return Promise.resolve(state.latest);
    }

    const previous = state.pending;
    const release = this.retain(key, state);
    const run = async () => {
      await previous;
      if (state.latest && state.latest.organizationId === organizationId)
        return state.latest;

      const current = state.latest
        ? await this.unseal(state.latest.sealedSession)
        : credentials;
      const currentKey = tokenHash(current.refreshToken);
      const releaseCurrent = this.retain(currentKey, state);
      try {
        const next = await rotateSession(current, organizationId);
        const successor = await this.unseal(next.sealedSession);
        state.latest = next;
        this.recent.set(currentKey, state);
        this.recent.set(tokenHash(successor.refreshToken), state);
        return next;
      } finally {
        releaseCurrent();
      }
    };

    const pending = run().finally(() => {
      if (state.pending === pending) delete state.pending;
      release();
    });
    state.pending = pending;
    return organizationId === undefined
      ? this.waitForCurrent(state, pending)
      : pending;
  }
}
