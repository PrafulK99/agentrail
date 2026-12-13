import { describe, expect, it } from 'vitest';

import {
  decodeOtlp,
  OtlpDecodingError,
} from '../../src/adapters/otlp/codec.js';
import { normalizeOtlp } from '../../src/modules/journey-ingest/otlp-normalize.js';

// Independent OTLP 1.9 wire fixture: service.name, one SERVER span, fixed64
// timestamps. IDs on the wire are bytes; OTLP JSON represents them as hex.
const BINARY =
  '0a600a210a1f0a0c736572766963652e6e616d65120f0a0d6167656e747261696c2d617069123b12390a100123456789abcdef0123456789abcdef12080123456789abcdef2a076261636b656e6430023940a247ceefa7e418418056deceefa7e418';

describe('OTLP transport interoperability', () => {
  // Fails if byte IDs become base64 or nanoseconds round through a JS integer.
  it('decodes protobuf into the same journey evidence as OTLP JSON', () => {
    const json = {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: 'agentrail-api' } },
            ],
          },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: '0123456789abcdef0123456789abcdef',
                  spanId: '0123456789abcdef',
                  name: 'backend',
                  kind: 2,
                  startTimeUnixNano: '1793743200000123456',
                  endTimeUnixNano: '1793743200010000000',
                },
              ],
            },
          ],
        },
      ],
    };
    const binary = normalizeOtlp(
      decodeOtlp('traces', 'protobuf', Buffer.from(BINARY, 'hex')),
    );
    const text = normalizeOtlp(
      decodeOtlp('traces', 'json', Buffer.from(JSON.stringify(json))),
    );
    expect(binary).toEqual(text);
    expect(binary.spans[0]).toMatchObject({
      traceId: '0123456789abcdef0123456789abcdef',
      start: 1793743200000.1235,
    });
    const numeric = JSON.stringify(json)
      .replace('"1793743200000123456"', '1793743200000123456')
      .replace('"1793743200010000000"', '1.79374320001e18');
    expect(
      decodeOtlp('traces', 'json', Buffer.from(numeric)).request,
    ).toMatchObject({
      resourceSpans: [
        {
          scopeSpans: [
            { spans: [{ startTimeUnixNano: '1793743200000123456' }] },
          ],
        },
      ],
    });
    const exponent = JSON.stringify(json).replace(
      '"1793743200010000000"',
      '"1.79374320001e18"',
    );
    const unknown = JSON.stringify({
      ...json,
      ignored: { timeUnixNano: 'not an integer' },
    });
    for (const encoded of [numeric, exponent, unknown]) {
      expect(
        normalizeOtlp(decodeOtlp('traces', 'json', Buffer.from(encoded))),
      ).toEqual(binary);
    }
  });

  // Fails if corrupt wire payloads become acknowledged empty exports.
  it.each([
    ['json', Buffer.from('{broken')],
    ['protobuf', Buffer.from([0x0a, 0xff])],
    ['protobuf', Buffer.from([0x0f])],
  ] as const)(
    'classifies malformed %s as a permanent decode rejection',
    (encoding, bytes) => {
      expect(() => decodeOtlp('traces', encoding, bytes)).toThrow(
        OtlpDecodingError,
      );
    },
  );
});
