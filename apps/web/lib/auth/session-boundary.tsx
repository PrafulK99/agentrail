'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { useSession } from '@agentrail/web-auth';
import { useQueryClient } from '@tanstack/react-query';
import { unstable_isUnrecognizedActionError } from 'next/navigation';
import { readSessionIdentity } from './actions';
import {
  blockSession,
  isSessionRetired,
  sessionChannel,
  sessionResumedEvent,
  sessionRetiredEvent,
} from './session-events';
import { routes } from '../routes';

export function SessionBoundary({
  children,
  fallback,
}: {
  children: ReactNode;
  fallback: ReactNode;
}) {
  const { user, sessionId, organizationId } = useSession();
  const userId = user?.id;
  const cache = useQueryClient();
  const [retired, setRetired] = useState(false);
  useEffect(() => {
    let active = true;
    let checking = false;
    const block = () => {
      if (!active) return;
      setRetired(true);
      void cache.cancelQueries();
      cache.clear();
    };
    const retire = (destination: string) => {
      if (!active) return;
      blockSession();
      window.location.replace(destination);
    };
    const reconcile = async () => {
      if (
        isSessionRetired() ||
        checking ||
        document.visibilityState !== 'visible'
      )
        return;
      checking = true;
      try {
        const current = await readSessionIdentity();
        if (!active || isSessionRetired()) return;
        if (
          current.userId !== userId ||
          current.sessionId !== sessionId ||
          current.organizationId !== organizationId
        )
          retire(current.userId ? routes.home : routes.login);
      } catch (error) {
        const outdated = unstable_isUnrecognizedActionError(error);
        // Unexpected failures remain visible to browser error reporting.
        if (!outdated) reportError(error);
        if (!active || isSessionRetired()) return;
        if (outdated) {
          // An old tab can outlive its deployment's actions. Load the current
          // page so the server verifies the existing cookie with current code.
          blockSession();
          window.location.reload();
          return;
        }
        // Session identity is unconfirmed; do not keep rendering cached data.
        retire(routes.authError);
      } finally {
        checking = false;
      }
    };
    const onFocus = () => void reconcile();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void reconcile();
    };
    const onRetired = block;
    const onResumed = () => {
      if (!active) return;
      setRetired(false);
    };
    const channel = new BroadcastChannel(sessionChannel);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (isSessionRetired()) return;
      if (event.data === 'organization-changed') retire(routes.productHome);
      if (event.data === 'session-invalidated') retire(routes.authError);
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener(sessionRetiredEvent, onRetired);
    window.addEventListener(sessionResumedEvent, onResumed);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      active = false;
      channel.close();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener(sessionRetiredEvent, onRetired);
      window.removeEventListener(sessionResumedEvent, onResumed);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [cache, userId, sessionId, organizationId]);
  return retired ? fallback : children;
}
