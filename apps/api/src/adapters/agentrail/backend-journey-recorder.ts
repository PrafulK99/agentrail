import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
import type { IncomingMessage } from 'node:http';

import { context } from '@opentelemetry/api';

import { InvariantViolationError } from '../../errors/index.js';
import type {
  BackendJourneyRecorder,
  WrapJourneyTool,
} from '../../ports/backend-journey-recorder.js';
import type { RecordedPrincipal } from '../../ports/journey-recorder.js';

/**
 * Which arriving requests the Node SDK records: its `ignoreIncomingRequest`.
 * Made before `init`, which takes it, and before the API that installs its
 * policy exists.
 */
export interface JourneyArrivals {
  readonly ignoreIncomingRequest: (request: IncomingMessage) => boolean;
  readonly recordWhen: (
    recordable: (request: IncomingMessage) => boolean,
  ) => void;
  readonly recording: (request: IncomingMessage) => boolean;
}

/** The API's policy first, then `admit` (the shadow's bound), for each request as it arrives. */
export function journeyArrivals(
  admit: (request: IncomingMessage) => boolean = () => true,
): JourneyArrivals {
  let recordable: ((request: IncomingMessage) => boolean) | undefined;
  const recorded = new WeakSet<IncomingMessage>();
  return {
    ignoreIncomingRequest: (request) => {
      if (recordable?.(request) !== true || !admit(request)) return true;
      recorded.add(request);
      return false;
    },
    recordWhen: (policy) => {
      if (recordable !== undefined)
        throw new InvariantViolationError(
          'One API records the journeys of one Node SDK installation',
        );
      recordable = policy;
    },
    recording: (request) => recorded.has(request),
  };
}

/** Structural boundary for the separately published agentrail-node package. */
export interface NodeJourneyInstallation {
  readonly client: {
    identify(
      identity: Pick<RecordedPrincipal, 'kind' | 'id'> & {
        actingUserId?: string;
      },
    ): void;
    shutdown(): Promise<void>;
  };
  readonly wrapTool: WrapJourneyTool;
}

/** The SDK records each request it admits as it arrives; this names the agent once the API has verified it. */
export function createBackendJourneyRecorder(
  arrivals: JourneyArrivals,
  installation: NodeJourneyInstallation,
): BackendJourneyRecorder {
  // A tool called for a request the SDK is not recording would start a
  // trace of its own.
  const recorded = new AsyncLocalStorage<true>();
  // Made before any request: its scope holds none of the SDK's request state.
  const beforeRequests = new AsyncResource('JourneyOutsideCapture');
  return {
    recordArrivals: (recordable) => {
      arrivals.recordWhen(recordable);
    },
    begin({ raw, principal }) {
      if (!arrivals.recording(raw)) return undefined;
      if (principal !== null)
        installation.client.identify({
          kind: principal.kind,
          id: principal.id,
          ...(principal.actingUserId === null
            ? {}
            : { actingUserId: principal.actingUserId }),
        });
      return { run: (work) => recorded.run(true, work) };
    },
    wrapTool: (name, handler) => {
      const captured = installation.wrapTool(name, handler);
      return async (...args) =>
        recorded.getStore() === true ? captured(...args) : handler(...args);
    },
    outsideCapture: (work) => {
      // The application's own OpenTelemetry context, Sentry's, goes on as it was.
      const active = context.active();
      return beforeRequests.runInAsyncScope(() => context.with(active, work));
    },
    shutdown: () => installation.client.shutdown(),
  };
}
