/**
 * The product's answer in a problem key: the status and error code when judging read one, else judging's
 * first error line with the values that differ run to run masked, as
 * Rollbar's grouping strips them. Shared by Analytics' stuck view and
 * Recommendations; both group on the same text.
 */

/** What judging stored about the product's answer on one failure. */
export interface FailureAnswer {
  readonly responseStatus: number | null;
  readonly errorCode: string | null;
  readonly responseText: string | null;
}

/** The answer of a request the product never answered. */
export const NO_ANSWER = 'no answer';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// The runtime writes `[argus-secret---…]` where a secret was, as long as the
// secret was, so two runs with two keys of different lengths differ only there.
const SECRET_MARKER = /\[argus-secret-*\]/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const URL_TEXT = /https?:\/\/[^\s"'<>()[\]{}]+/g;
const IP = /(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\w.])/g;
const DATE =
  /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g;
const TIME = /(?<![\w:])\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?![\w:])/g;
// A short lowercase prefix, an underscore and a tail holding a digit: `po_31x`.
// `tenant_id` and `invalid_amount` hold no digit and stay words.
const PREFIXED_ID =
  /(?<![\w])[a-z]{1,6}_(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{3,}(?![\w])/g;
// Hex of four or more digits, holding a digit and a letter: `4f0c`, not `404`.
const HEX = /(?<![\w])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{4,}(?![\w])/gi;
const NUMBER = /(?<![\w.])\d+(?:\.\d+)*(?![\w])/g;
// Rollbar keeps a status code: 100–599 right after one of these words.
const STATUS_BEFORE =
  /(?:\bHTTP(?:\/\d+(?:\.\d+)?)?|\bstatus|\berror|\bcode|\breturned)\s*[:=]?\s*$/i;

/**
 * The key's answer: `400 invalid_amount`, `404`, the masked first error line,
 * or `no answer`.
 */
export function maskedAnswer(answer: FailureAnswer): string {
  if (answer.responseStatus !== null) {
    return answer.errorCode === null
      ? String(answer.responseStatus)
      : `${String(answer.responseStatus)} ${answer.errorCode}`;
  }
  if (answer.responseText === null) return NO_ANSWER;
  return maskLine(answer.responseText.trim());
}

/**
 * "Payout po_31x not found" → "Payout <id> not found"; "The requested URL
 * returned error: 404" stays as it is.
 */
export function maskLine(line: string): string {
  return line
    .replace(SECRET_MARKER, '<secret>')
    .replace(EMAIL, '<email>')
    .replace(URL_TEXT, (url) => renderUrl(url))
    .replace(UUID, '<id>')
    .replace(IP, '<ip>')
    .replace(DATE, '<date>')
    .replace(TIME, '<time>')
    .replace(PREFIXED_ID, '<id>')
    .replace(HEX, '<id>')
    .replace(NUMBER, (digits: string, offset: number, text: string) =>
      isKeptStatus(digits, text.slice(0, offset)) ? digits : '<number>',
    );
}

function isKeptStatus(digits: string, before: string): boolean {
  if (digits.length === 1) return true;
  if (digits.includes('.')) return false;
  const value = Number(digits);
  return value >= 100 && value <= 599 && STATUS_BEFORE.test(before);
}

/**
 * A URL as a place: host and path, id segments written `<id>`, query and
 * anchor dropped, so two runs on two records of one page are one place.
 */
export function renderUrl(url: string): string {
  const trimmed = url.replace(/[.,;:!?]+$/, '');
  const withoutScheme = trimmed.replace(/^https?:\/\//, '');
  const hostEnd = withoutScheme.search(/[/?#]/);
  const host = hostEnd === -1 ? withoutScheme : withoutScheme.slice(0, hostEnd);
  const path = hostEnd === -1 ? '' : withoutScheme.slice(hostEnd);
  return `${host}${maskPath(path)}${url.slice(trimmed.length)}`;
}

/**
 * A path with its query and anchor dropped and each id segment written
 * `<id>`: an OpenAPI template's `{id}` and an as-run `po_31x` read the same.
 */
export function maskPath(path: string): string {
  const bare = path.replace(/[?#].*$/, '');
  return bare
    .split('/')
    .map((segment) => (isIdSegment(segment) ? '<id>' : segment))
    .join('/');
}

const TEMPLATE_SEGMENT = /^\{[^}]+\}$/;
const DIGITS_SEGMENT = /^\d+$/;
const UUID_SEGMENT = new RegExp(`^${UUID.source}$`, 'i');
const PREFIXED_ID_SEGMENT = new RegExp(`^${PREFIXED_ID.source}$`);
const HEX_SEGMENT = new RegExp(`^${HEX.source}$`, 'i');
// An opaque id: eight or more letters and digits with no separator, holding
// two digits or more. A slug (`post-v2oauth-refresh`, `ct_search_api_v1`)
// names a page and stays.
const OPAQUE_SEGMENT = /^(?=(?:.*\d){2})(?=.*[A-Za-z])[A-Za-z0-9]{8,}$/;
const ID_SEGMENTS = [
  TEMPLATE_SEGMENT,
  DIGITS_SEGMENT,
  UUID_SEGMENT,
  PREFIXED_ID_SEGMENT,
  HEX_SEGMENT,
  OPAQUE_SEGMENT,
];

/** Whether a path or argument segment is a run-to-run value: an id, a uuid, a number. */
export function isIdSegment(segment: string): boolean {
  return ID_SEGMENTS.some((pattern) => pattern.test(segment));
}
