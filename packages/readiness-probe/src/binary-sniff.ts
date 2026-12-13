/**
 * Resource-header binary sniffing per the WHATWG MIME Sniffing Standard
 * ("identifying a resource with an unknown MIME type").
 *
 * Kept as a small standalone helper rather than an external file-magic library
 * because the collector specifically implements the WHATWG 1,445-byte resource
 * header rule for untyped / `application/octet-stream` page reads without
 * adding extra runtime dependencies to the collector image.
 *
 * https://mimesniff.spec.whatwg.org/#reading-the-resource-header
 * https://mimesniff.spec.whatwg.org/#identifying-a-resource-with-an-unknown-mime-type
 */

/** Maximum bytes of a resource header inspected by the WHATWG algorithm. */
export const RESOURCE_HEADER_BYTES = 1445;

/** ASCII `%PDF-` signature at offset 0. */
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;

/** UTF-8 byte order mark (`EF BB BF`) at offset 0. */
const UTF8_BOM = [0xef, 0xbb, 0xbf] as const;

/**
 * WHATWG "binary data byte": control bytes excluding whitespace (HT, LF, FF,
 * CR) and ESC.
 * https://mimesniff.spec.whatwg.org/#binary-data-byte
 */
const BINARY_RANGE_LOW_MAX = 0x08;
const BINARY_VERTICAL_TAB = 0x0b;
const BINARY_RANGE_MID_MIN = 0x0e;
const BINARY_RANGE_MID_MAX = 0x1a;
const BINARY_RANGE_HIGH_MIN = 0x1c;
const BINARY_RANGE_HIGH_MAX = 0x1f;

function startsWithBytes(
  bytes: Uint8Array,
  prefix: readonly number[],
): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++)
    if (bytes[i] !== prefix[i]) return false;
  return true;
}

function isBinaryDataByte(byte: number): boolean {
  return (
    byte <= BINARY_RANGE_LOW_MAX ||
    byte === BINARY_VERTICAL_TAB ||
    (byte >= BINARY_RANGE_MID_MIN && byte <= BINARY_RANGE_MID_MAX) ||
    (byte >= BINARY_RANGE_HIGH_MIN && byte <= BINARY_RANGE_HIGH_MAX)
  );
}

/**
 * Whether an untyped body's first bytes are a file rather than text: a `%PDF-`
 * signature, or a WHATWG binary data byte (which image, audio, video, and
 * archive headers carry in practice). A UTF-8 BOM is treated as text; a UTF-16
 * BOM is not exempted because page bodies are decoded as UTF-8 and its NUL
 * bytes make it binary here.
 */
export function binaryResourceHeader(header: Uint8Array): boolean {
  if (startsWithBytes(header, PDF_SIGNATURE)) return true;
  if (startsWithBytes(header, UTF8_BOM)) return false;
  return header.some(isBinaryDataByte);
}

/**
 * Inspects at most the first `RESOURCE_HEADER_BYTES` across streamed chunks
 * without copying a single chunk unnecessarily.
 */
export function opensAsBinaryResource(chunks: readonly Uint8Array[]): boolean {
  const first = chunks[0];
  if (!first) return false;
  if (chunks.length === 1 || first.length >= RESOURCE_HEADER_BYTES)
    return binaryResourceHeader(first.subarray(0, RESOURCE_HEADER_BYTES));
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.length;
    if (total >= RESOURCE_HEADER_BYTES) break;
  }
  const length = Math.min(total, RESOURCE_HEADER_BYTES);
  const header = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    const remaining = length - offset;
    if (remaining <= 0) break;
    const slice =
      chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
    header.set(slice, offset);
    offset += slice.length;
  }
  return binaryResourceHeader(header);
}
