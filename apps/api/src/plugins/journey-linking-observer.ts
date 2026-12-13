import type { FastifyPluginCallback } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

import { withDatabaseErrorTranslation } from '../errors/database-error.js';
import type { JourneyLinkingHealth } from '../modules/journey-linking/health-service.js';
import { reportException, type Telemetry } from '../observability/reporter.js';

interface ObserverOptions {
  readonly health: JourneyLinkingHealth;
  readonly telemetry: Telemetry;
  readonly environment: string;
  readonly intervalMs?: number;
}

/**
 * Runs in the API process, never in Inngest. A pause of the account cannot
 * pause this observation of its durable work. No overlap, no new connection
 * pool; onClose drains the current read before the database closes.
 */
const registerObserver: FastifyPluginCallback<ObserverOptions> = (
  app,
  options,
  done,
) => {
  let after: string | null = null;
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: Promise<void> | undefined;
  async function observe(): Promise<void> {
    try {
      const page = await withDatabaseErrorTranslation(() =>
        options.health.page(after),
      );
      after = page.after;
      app.log.info(
        {
          environment: options.environment,
          sampledWorkspaces: page.sampledWorkspaces,
          oldestPendingSeconds: page.oldestPendingSeconds,
          observerHeartbeat: 1,
          scanComplete: after === null,
        },
        'journey linking observed',
      );
    } catch (error) {
      // This lifecycle boundary reports the failed observation, then tries a
      // new scan next time. No healthy heartbeat is emitted for a failed read.
      after = null;
      app.log.error({ err: error }, 'journey linking observation failed');
      reportException(options.telemetry, error);
    } finally {
      if (!stopping)
        timer = setTimeout(tick, options.intervalMs ?? 60_000).unref();
    }
  }
  function tick() {
    current = observe();
  }
  app.addHook('onReady', (ready) => {
    tick();
    ready();
  });
  app.addHook('onClose', async () => {
    stopping = true;
    clearTimeout(timer);
    await current;
  });
  done();
};

export const journeyLinkingObserverPlugin = fastifyPlugin(registerObserver, {
  name: 'journey-linking-observer',
});
