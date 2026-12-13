import { expect, it } from 'vitest';
import {
  RESOURCE_HEADER_BYTES,
  binaryResourceHeader,
  opensAsBinaryResource,
} from '../src/binary-sniff.js';

it('identifies PDF signatures, binary data bytes, and BOMs per WHATWG MIME sniffing', () => {
  // Fails if someone drops the %PDF- signature check, exempts UTF-16 BOM,
  // or misclassifies WHATWG binary data bytes vs text whitespace.
  expect(binaryResourceHeader(Buffer.from('%PDF-1.7\n'))).toBe(true);
  expect(
    binaryResourceHeader(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello')]),
    ),
  ).toBe(false);
  // UTF-16 LE BOM has NUL bytes and is not exempted since bodies decode as UTF-8.
  expect(binaryResourceHeader(Buffer.from([0xff, 0xfe, 0x61, 0x00]))).toBe(
    true,
  );
  // Plain text with allowed whitespace (HT, LF, FF, CR, ESC) is text.
  expect(
    binaryResourceHeader(
      Buffer.from([0x09, 0x0a, 0x0c, 0x0d, 0x1b, 0x41, 0x42]),
    ),
  ).toBe(false);
  // Control bytes in WHATWG binary-data-byte ranges are binary.
  for (const byte of [0x00, 0x08, 0x0b, 0x0e, 0x1a, 0x1c, 0x1f])
    expect(binaryResourceHeader(new Uint8Array([0x41, byte]))).toBe(true);
});

it('inspects only the first RESOURCE_HEADER_BYTES across multiple chunks', () => {
  // Fails if someone ignores bytes past the first chunk or inspects past the
  // 1,445-byte WHATWG resource header boundary.
  const textPrefix = new Uint8Array(RESOURCE_HEADER_BYTES - 1).fill(0x20);
  expect(opensAsBinaryResource([textPrefix, new Uint8Array([0x00])])).toBe(
    true,
  );
  const fullHeader = new Uint8Array(RESOURCE_HEADER_BYTES).fill(0x20);
  expect(opensAsBinaryResource([fullHeader, new Uint8Array([0x00])])).toBe(
    false,
  );
});
