import type {
  CaptureDestination,
  CaptureRouting,
} from '../../ports/capture-routing.js';

/**
 * The hosted product's routing: `postgres` keeps capture in PostgreSQL;
 * `dual` and `clickhouse_reads` also queue it for ClickHouse after the
 * commit; `clickhouse` queues it alone.
 */
export const pipelineModeCaptureRouting: CaptureRouting = {
  destinationOf(mode): CaptureDestination {
    switch (mode) {
      case 'postgres':
        return 'persist';
      case 'dual':
      case 'clickhouse_reads':
        return 'persist-then-queue';
      case 'clickhouse':
        return 'queue-only';
    }
  },
};
