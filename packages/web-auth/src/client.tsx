'use client';

import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ReactNode,
} from 'react';
import type { LoadSession, SessionIdentity } from './types';

class MissingWebAuthProviderError extends Error {}

export interface WebAuthClient {
  identity: SessionIdentity;
  getAuth: (options?: { ensureSignedIn?: boolean }) => Promise<void>;
  getAccessToken: () => Promise<string | undefined>;
  refresh: () => Promise<string | undefined>;
}

const Context = createContext<WebAuthClient | null>(null);

export function WebAuthSessionProvider({
  value,
  children,
}: {
  value: WebAuthClient;
  children: ReactNode;
}) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function WebAuthProvider({
  initialAuth,
  loadSession,
  children,
}: {
  initialAuth: SessionIdentity;
  loadSession: LoadSession;
  children: ReactNode;
}) {
  const [identity, setIdentity] = useState(initialAuth);
  const read = useCallback(
    async (refresh: boolean) => {
      const session = await loadSession(refresh);
      setIdentity(session.identity);
      return session.token;
    },
    [loadSession],
  );
  const getAuth = useCallback(async () => {
    await read(false);
  }, [read]);
  const getAccessToken = useCallback(() => read(false), [read]);
  const refresh = useCallback(() => read(true), [read]);
  return (
    <WebAuthSessionProvider
      value={{ identity, getAuth, getAccessToken, refresh }}
    >
      {children}
    </WebAuthSessionProvider>
  );
}

function useWebAuth() {
  const context = useContext(Context);
  if (!context)
    throw new MissingWebAuthProviderError('WebAuthProvider is required');
  return context;
}

export function useSession() {
  const { identity, getAuth } = useWebAuth();
  return { ...identity, getAuth };
}

export function useAccessToken() {
  const { getAccessToken, refresh } = useWebAuth();
  return { getAccessToken, refresh };
}
