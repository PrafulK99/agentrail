import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import {
  INSPECTION_REDIRECT_URI,
  type SimulationPersonaPage,
  type SimulationPersonaPageAnswer,
} from '@agentrail/contracts';

import type { ContainerRuntime } from '../src/container/agent-container.js';
import {
  afterSignedIn,
  createBrowserSignIn,
  driveSignIn,
  removeLeftSignIns,
} from '../src/inspect/browser-sign-in.js';
import type { CdpConnection, CdpEvent } from '../src/inspect/cdp.js';
import { InspectionBrowserError } from '../src/inspect/run-inspection.js';

/**
 * A connector inspection's browser that stays alive without ever saying its
 * CDP endpoint is up: the check's stop still ends the wait, and the browser
 * is stopped and its folder removed.
 */

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function silentBrowserRuntime(stopped: string[]): ContainerRuntime {
  const unused = () => {
    throw new Error('not used by an inspection sign-in');
  };
  let exited = (): void => undefined;
  const finished = new Promise<void>((resolve) => {
    exited = resolve;
  });
  return {
    ensureImage: () => Promise.resolve({ kind: 'present' }),
    copyPreparedCode: unused,
    commitOverlay: unused,
    createRunNetworks: unused,
    createOutsideNetwork: (name) =>
      Promise.resolve({ kind: 'created', network: name }),
    removeNetworks: () => Promise.resolve(),
    startProxy: unused,
    startBrowser: unused,
    startInspectionBrowser: () => ({
      events: Readable.from([]),
      errors: Readable.from([]),
      errorTail: new PassThrough(),
      // Alive, and never says it is up, until it is stopped.
      finished,
      recentErrors: () => '',
      producedOutput: () => false,
      firstOutput: new Promise<void>(() => undefined),
    }),
    startProbe: unused,
    addressOn: unused,
    execInProxy: unused,
    start: unused,
    stop: (name) => {
      stopped.push(name);
      exited();
      return Promise.resolve();
    },
    readExit: unused,
    remove: () => Promise.resolve(),
  };
}

describe('an inspection browser sign-in', () => {
  // Fails if someone races the browser's startup without the check's signal:
  // the wait never ends, and the check holds its runner slot forever.
  it('stops waiting on a browser that never comes up when the check stops', async () => {
    const runRoot = await mkdtemp(join(tmpdir(), 'inspect-sign-in-'));
    roots.push(runRoot);
    const stopped: string[] = [];
    const signIn = createBrowserSignIn({
      container: silentBrowserRuntime(stopped),
      browserImage: 'registry.test/argus/browser@sha256:' + 'b'.repeat(64),
      runRoot,
      stopGraceSeconds: 1,
      persona: () => Promise.reject(new Error('never asked')),
    });
    const stop = new AbortController();

    const signingIn = signIn(
      {
        inspectionId: '0195a000-0000-7000-8000-000000000009',
        authorizationUrl: new URL('https://auth.example.test/authorize'),
        login: 'tester@example.test',
        password: 'not-a-secret',
      },
      stop.signal,
    );
    setTimeout(() => {
      stop.abort(new Error('the inspection stopped'));
    }, 50);

    await expect(signingIn).rejects.toBeInstanceOf(InspectionBrowserError);
    expect(stopped).toEqual([
      'argus-inspect-0195a000-0000-7000-8000-000000000009',
    ]);
    expect(await readdir(runRoot)).toEqual([]);
  }, 2_000);
});

describe('a killed sign-in at startup', () => {
  // Fails if someone stops removing the folder of a sign-in whose browser or
  // network the sweep took -- a signed-in browser profile and the recording
  // of the sign-in stay on the host -- or removes every sign-in's folder,
  // including a live one of another runner that shares the run root.
  it('removes the folders of the sign-ins the sweep took, and no other', async () => {
    const runRoot = await mkdtemp(join(tmpdir(), 'inspect-left-'));
    roots.push(runRoot);
    const browserLeft = '0195a000-0000-7000-8000-00000000000a';
    const networkLeft = '0195a000-0000-7000-8000-00000000000b';
    const anotherRunner = '0195a000-0000-7000-8000-00000000000c';
    for (const id of [browserLeft, networkLeft, anotherRunner]) {
      await mkdir(join(runRoot, `inspection-${id}`, 'browser'), {
        recursive: true,
      });
      await writeFile(
        join(runRoot, `inspection-${id}`, 'browser', 'video.mp4'),
        'x',
      );
    }

    const left = await removeLeftSignIns(runRoot, [
      'argus-run-0195a000-0000-7000-8000-000000000001',
      `argus-inspect-${browserLeft}`,
      `argus-inspect-${networkLeft}-outside`,
    ]);

    expect(left.problems).toEqual([]);
    expect(await readdir(runRoot)).toEqual([`inspection-${anotherRunner}`]);
  });
});

describe('the page after an inspection signs in', () => {
  // Fails if someone drops the `signed_out` answer: the sign-in goes on to
  // look for a consent button on a login page, and the inspection ends as
  // a consent not found instead of a failed sign-in.
  it.each([
    {
      state: 'signed_out' as const,
      ended: {
        kind: 'sign_in_failed',
        reason: 'the page after signing in is still signed out',
      },
    },
    {
      state: 'error' as const,
      ended: {
        kind: 'sign_in_failed',
        reason: 'the page after signing in is an error',
      },
    },
    { state: 'second_factor' as const, ended: { kind: 'second_factor' } },
    { state: 'signed_in' as const, ended: undefined },
  ])('ends a $state page as $ended.kind', ({ state, ended }) => {
    expect(afterSignedIn({ state })).toEqual(ended);
  });
});

function fakeSignInCdp() {
  const listeners = new Set<(event: CdpEvent) => void>();
  const methods: string[] = [];
  const emit = (event: CdpEvent) => {
    for (const listener of listeners) listener(event);
  };
  let stage: 'login' | 'after_login' = 'login';
  const cdp: CdpConnection = {
    send(method) {
      methods.push(method);
      if (method === 'Target.createTarget') {
        return Promise.resolve({ targetId: 'target-1' });
      }
      if (method === 'Target.attachToTarget') {
        return Promise.resolve({ sessionId: 'session-1' });
      }
      if (method === 'Page.navigate') {
        queueMicrotask(() => {
          emit({
            method: 'Page.loadEventFired',
            params: {},
            sessionId: 'session-1',
          });
        });
        return Promise.resolve({});
      }
      if (method === 'Target.getTargetInfo') {
        return Promise.resolve({
          targetInfo: {
            url:
              stage === 'login'
                ? 'https://auth.example.test/login'
                : 'https://auth.example.test/redirecting',
          },
        });
      }
      if (method === 'Accessibility.getFullAXTree') {
        return Promise.resolve({
          nodes:
            stage === 'login'
              ? [
                  {
                    role: { value: 'textbox' },
                    name: { value: 'Email' },
                    backendDOMNodeId: 101,
                  },
                  {
                    role: { value: 'textbox' },
                    name: { value: 'Password' },
                    backendDOMNodeId: 102,
                  },
                  {
                    role: { value: 'button' },
                    name: { value: 'Sign in' },
                    backendDOMNodeId: 103,
                  },
                ]
              : [
                  {
                    role: { value: 'heading' },
                    name: { value: 'Completing sign-in' },
                    backendDOMNodeId: 201,
                  },
                  {
                    role: { value: 'button' },
                    name: { value: 'Continue' },
                    backendDOMNodeId: 202,
                  },
                ],
        });
      }
      if (method === 'DOM.resolveNode') {
        return Promise.resolve({ object: { objectId: 'obj-1' } });
      }
      if (method === 'DOM.getBoxModel') {
        return Promise.resolve({
          model: { content: [10, 10, 110, 10, 110, 50, 10, 50] },
        });
      }
      if (method === 'Input.dispatchMouseEvent') {
        if (stage === 'login') {
          stage = 'after_login';
          queueMicrotask(() => {
            emit({
              method: 'Page.loadEventFired',
              params: {},
              sessionId: 'session-1',
            });
          });
        }
        return Promise.resolve({});
      }
      return Promise.resolve({});
    },
    onEvent(listener) {
      listeners.add(listener);
    },
    closed: new Promise<void>(() => undefined),
    close() {
      listeners.clear();
    },
  };
  return { cdp, emit, methods };
}

describe('OAuth redirect race during consent lookup', () => {
  const CALLBACK_URL = `${INSPECTION_REDIRECT_URI}?code=code-1&state=state-1`;
  const request = {
    inspectionId: '0195a000-0000-7000-8000-000000000010',
    authorizationUrl: new URL('https://auth.example.test/authorize'),
    login: 'tester@example.test',
    password: 'not-a-secret',
  };

  // Fails if someone returns `consent_not_found` on `{ node: null }` or clicks
  // a node before checking `done()` after awaiting the consent_button answer:
  // a page that auto-redirects to the OAuth callback while the persona is
  // answering would falsely fail with `consent_not_found` or click a stale node.
  it.each([
    { label: '{ node: null }', consentAnswer: { node: null } },
    { label: '{ node: 2 }', consentAnswer: { node: 2 } },
  ])(
    'returns the caught redirect when it arrives while consent_button answers $label',
    async ({ consentAnswer }) => {
      const { cdp, emit, methods } = fakeSignInCdp();
      let clicksBeforeConsent = 0;
      const persona = (
        _id: string,
        page: SimulationPersonaPage,
      ): Promise<SimulationPersonaPageAnswer> => {
        if (page.purpose === 'login_fields') {
          return Promise.resolve({ login: 1, password: 2, submit: 3 });
        }
        if (page.purpose === 'signed_in') {
          return Promise.resolve({ state: 'signed_in' });
        }
        clicksBeforeConsent = methods.filter(
          (m) => m === 'Input.dispatchMouseEvent',
        ).length;
        // Redirect lands while the persona consent call is in flight.
        emit({
          method: 'Fetch.requestPaused',
          params: {
            requestId: 'req-redirect-1',
            request: { url: CALLBACK_URL },
          },
          sessionId: 'session-1',
        });
        return Promise.resolve(consentAnswer);
      };

      const result = await driveSignIn({ persona }, cdp, request);

      expect(result).toEqual({ kind: 'redirected', url: CALLBACK_URL });
      expect(
        methods.filter((m) => m === 'Input.dispatchMouseEvent'),
      ).toHaveLength(clicksBeforeConsent);
    },
  );

  // Fails if someone loops all consent pages or tries to click when the
  // persona answers `{ node: null }` and no redirect arrived.
  it('returns consent_not_found immediately when consent_button answers { node: null } without a redirect', async () => {
    const { cdp, methods } = fakeSignInCdp();
    let consentCalls = 0;
    let clicksBeforeConsent = 0;
    const persona = (
      _id: string,
      page: SimulationPersonaPage,
    ): Promise<SimulationPersonaPageAnswer> => {
      if (page.purpose === 'login_fields') {
        return Promise.resolve({ login: 1, password: 2, submit: 3 });
      }
      if (page.purpose === 'signed_in') {
        return Promise.resolve({ state: 'signed_in' });
      }
      consentCalls += 1;
      clicksBeforeConsent = methods.filter(
        (m) => m === 'Input.dispatchMouseEvent',
      ).length;
      return Promise.resolve({ node: null });
    };

    const result = await driveSignIn({ persona }, cdp, request);

    expect(result).toEqual({ kind: 'consent_not_found' });
    expect(consentCalls).toBe(1);
    expect(
      methods.filter((m) => m === 'Input.dispatchMouseEvent'),
    ).toHaveLength(clicksBeforeConsent);
  });
});
