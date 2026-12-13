'use client';
import { routes } from '../routes';

export const sessionChannel = 'argus-session-context';
export const sessionRetiredEvent = 'argus-session-retired';
export const sessionResumedEvent = 'argus-session-resumed';
export type SessionChange = 'organization-changed' | 'session-invalidated';

export function notifySessionChange(change: SessionChange) {
  const channel = new BroadcastChannel(sessionChannel);
  channel.postMessage(change);
  channel.close();
}

let retired = false;
export function isSessionRetired() {
  return retired;
}

export function blockSession() {
  retired = true;
  window.dispatchEvent(new Event(sessionRetiredEvent));
}

export function resumeSession() {
  retired = false;
  window.dispatchEvent(new Event(sessionResumedEvent));
}

export function retireSession() {
  blockSession();
  window.location.replace(routes.authError);
}
