'use client';
import { unstable_rethrow } from 'next/navigation';
import { resetProductAnalytics } from '../analytics/client';
import { routes } from '../routes';
import { clearSession } from './actions';
import {
  blockSession,
  notifySessionChange,
  retireSession,
} from './session-events';

export async function signOutFromBrowser() {
  blockSession();
  resetProductAnalytics();
  try {
    await clearSession();
    window.location.replace(routes.login);
  } catch (error) {
    unstable_rethrow(error);
    retireSession();
  } finally {
    notifySessionChange('session-invalidated');
  }
}
