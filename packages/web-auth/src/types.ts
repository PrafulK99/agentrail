import type { NextMiddleware } from 'next/server';

export interface SessionUser {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  profilePictureUrl: string | null;
}

export type SessionIdentity =
  | { user: null; sessionId?: undefined; organizationId?: undefined }
  | { user: SessionUser; sessionId: string; organizationId?: string };

export type WebSession =
  | Extract<SessionIdentity, { user: null }>
  | (Extract<SessionIdentity, { user: SessionUser }> & { accessToken: string });

export interface SessionSnapshot {
  identity: SessionIdentity;
  token?: string;
}

export type LoadSession = (refresh: boolean) => Promise<SessionSnapshot>;

export interface WebAuthServer {
  authProxy: NextMiddleware;
  withSession(): Promise<WebSession>;
  refreshSession(organizationId?: string): Promise<WebSession>;
  logout(): Promise<void>;
}
