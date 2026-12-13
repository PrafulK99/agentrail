import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';
import { document } from '../api-auth/metadata.js';
import { inspectOpenapi } from '../api-auth/openapi.js';
import { object, verdict } from './common.js';
// This profile observes an explicitly advertised checkout API description.
// It never fetches an instance or executes a described operation.
export function inspectAcp(o: Observation, b: CaptureBundle) {
  const d = document(o, true);
  if (d.reason) return verdict(o, d.reason);
  if (!object(d.value) || !object(d.value.info))
    return verdict(o, 'acp.invalid_description');
  if (d.value.info.version !== '2026-01-30')
    return verdict(o, 'acp.unsupported_version');
  const structural = inspectOpenapi(o, b);
  if (structural.some((a) => a.outcome !== 'pass')) return structural;
  const paths = d.value.paths;
  if (!object(paths)) return verdict(o, 'acp.invalid_paths');
  const required = [
    ['/checkout_sessions', 'post', 'createCheckoutSession'],
    ['/checkout_sessions/{checkout_session_id}', 'get', 'getCheckoutSession'],
    [
      '/checkout_sessions/{checkout_session_id}',
      'post',
      'updateCheckoutSession',
    ],
    [
      '/checkout_sessions/{checkout_session_id}/complete',
      'post',
      'completeCheckoutSession',
    ],
    [
      '/checkout_sessions/{checkout_session_id}/cancel',
      'post',
      'cancelCheckoutSession',
    ],
  ] as const;
  for (const [path, method, id] of required) {
    const item = paths[path];
    const op = object(item) ? item[method] : null;
    if (!object(op) || op.operationId !== id || !object(op.responses))
      return verdict(o, 'acp.invalid_checkout_interface');
  }
  return verdict(o, null);
}
