import { expect, it } from 'vitest';
import { agentReadinessObservationSchema } from '../src/index.js';
const dns = {
  id: 'capture:1',
  attemptId: 'attempt',
  resourceId: 'agentrail-dns:v1:example.com.?types=1,65',
  surfaceIds: [],
  requestedUrl: 'agentrail-dns:v1:example.com.?types=1,65',
  finalUrl: 'agentrail-dns:v1:example.com.?types=1,65',
  capturedAt: '2026-09-10T00:00:00Z',
  kind: 'dns',
  request: { method: 'QUERY', headers: [], bodySha256: null },
  response: { status: null, headers: [], text: null },
  state: 'complete',
  reasonCode: null,
  payload: {
    schemaVersion: 1,
    queryName: 'example.com.',
    queryTypes: [1, 65],
    responses: [],
  },
};
it('accepts versioned grouped DNS identity and rejects payload or transport mismatches', () => {
  expect(agentReadinessObservationSchema.safeParse(dns).success).toBe(true);
  expect(
    agentReadinessObservationSchema.safeParse({
      ...dns,
      payload: { ...dns.payload, queryTypes: [65, 1] },
    }).success,
  ).toBe(false);
  expect(
    agentReadinessObservationSchema.safeParse({
      ...dns,
      finalUrl: 'agentrail-dns:v1:other.com.?types=1,65',
    }).success,
  ).toBe(false);
  expect(
    agentReadinessObservationSchema.safeParse({ ...dns, kind: 'http' }).success,
  ).toBe(false);
  expect(
    agentReadinessObservationSchema.safeParse({
      ...dns,
      requestedUrl: 'https://example.com/',
      finalUrl: 'https://example.com/',
    }).success,
  ).toBe(false);
});
it.each([
  { queryName: 'invalid name', queryTypes: [1] },
  { queryName: 'example.com.', queryTypes: [] },
  {
    queryName: 'example.com.',
    queryTypes: Array.from({ length: 33 }, (_, index) => index + 1),
  },
  { queryName: 'example.com.', queryTypes: [0] },
  { queryName: 'example.com.', queryTypes: [65536] },
])(
  'returns validation failure without throwing for malformed DNS payload %j',
  (input) => {
    let result:
      ReturnType<typeof agentReadinessObservationSchema.safeParse> | undefined;
    expect(() => {
      result = agentReadinessObservationSchema.safeParse({
        ...dns,
        payload: { ...dns.payload, ...input },
      });
    }).not.toThrow();
    expect(result?.success).toBe(false);
  },
);
it('rejects resourceId mismatch independently of valid DNS URLs and payload', () => {
  expect(
    agentReadinessObservationSchema.safeParse({
      ...dns,
      resourceId: 'agentrail-dns:v1:other.com.?types=1,65',
    }).success,
  ).toBe(false);
});
