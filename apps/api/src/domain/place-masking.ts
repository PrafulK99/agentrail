import { isIdSegment } from './answer-masking.js';

/**
 * The place every reader compares: a place as
 * judging stored it (`placeOf`, a request's with its host) with its
 * run-to-run values written `<id>`. One rule for every step kind, because a
 * `product_step` row stores no kind: each space-separated word loses its
 * query and anchor, and each `/` segment of it that passes the id-segment
 * test becomes `<id>`.
 *
 * `GET api.northwind.example/v1/pools/po_31x` → `GET api.northwind.example/v1/pools/<id>`;
 * `nw testbox run tb_8k2q` → `nw testbox run <id>`; `npm @nw/cli` stays.
 */
export function maskPlace(place: string): string {
  return place
    .split(' ')
    .map((word) =>
      word
        .replace(/[?#].*$/, '')
        .split('/')
        .map((segment) => (isIdSegment(segment) ? '<id>' : segment))
        .join('/'),
    )
    .join(' ');
}
