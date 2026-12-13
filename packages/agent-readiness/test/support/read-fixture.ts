import { readFileSync } from 'node:fs';
import {
  agentReadinessCaptureBundleSchema,
  type CaptureBundle,
} from '@agentrail/readiness-contracts';
export function readFixture(name: string): CaptureBundle {
  return agentReadinessCaptureBundleSchema.parse(
    JSON.parse(
      readFileSync(
        new URL('../fixtures/' + name + '.json', import.meta.url),
        'utf8',
      ),
    ),
  );
}
