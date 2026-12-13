import type { IncomingMessage } from 'node:http';

import type { RecordedPrincipal } from './journey-recorder.js';

/** A public MCP registration callback wrapper; the concrete SDK stays in the adapter. */
export type WrapJourneyTool = <Args extends unknown[], Result>(
  name: string,
  handler: (...args: Args) => Result | Promise<Result>,
) => (...args: Args) => Promise<Result>;

/** The handler of a request the SDK records: its MCP tool calls are that request's steps. */
export interface BackendJourneyScope {
  run<T>(work: () => T): T;
}

/**
 * Backend capture by the public Node SDK, which records each request as it
 * arrives, before Fastify or authentication has seen it.
 */
export interface BackendJourneyRecorder {
  /**
   * What the API records, as far as a request shows it on arrival. The
   * journey plugin installs it once, at registration; until then nothing is
   * recorded.
   */
  recordArrivals(recordable: (request: IncomingMessage) => boolean): void;
  /**
   * After authentication: names the agent the request was verified as, and
   * returns the scope its handler runs in. None for a request the SDK is not
   * recording.
   */
  begin(request: {
    raw: IncomingMessage;
    principal: RecordedPrincipal | null;
  }): BackendJourneyScope | undefined;
  readonly wrapTool: WrapJourneyTool;
  /**
   * Runs work outside every request the SDK records, as nothing a request
   * started would: the canonical recorder's call carries other requests'
   * events, and is none of the request it was sent from.
   */
  readonly outsideCapture: <T>(work: () => T) => T;
  shutdown(): Promise<void>;
}

/** The same capture beside canonical recording, at most one request at a time per process. */
export type ShadowJourneyRecorder = BackendJourneyRecorder;
