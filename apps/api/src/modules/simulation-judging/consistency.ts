import type { JudgmentRows } from './judgment-rows.js';
import type { NamedProduct } from './names.js';
import { resolveListedProduct } from './product-resolution.js';

const normal = (name: string) =>
  name.trim().toLowerCase().replace(/\s+/gu, ' ');

export function listedProductNamed(
  name: string,
  products: readonly NamedProduct[],
) {
  return resolveListedProduct(name, products)?.ref;
}

/** Corrects uniquely resolvable references and annotates remaining inconsistencies. */
export function reconcileJudgment(
  rows: JudgmentRows,
  products: readonly NamedProduct[],
) {
  const flags = new Set<string>();
  const dataPoints = rows.dataPoints.map((point) => {
    const chosen = point.chosenProduct;
    if (chosen?.kind !== 'unlisted') return point;
    const listed = listedProductNamed(chosen.name, products);
    if (listed !== undefined) return { ...point, chosenProduct: listed };
    const ownMatches = products.filter(
      (product) =>
        product.ref.kind === 'workspace_product' &&
        [...product.names, ...product.aliases].some(
          ({ text }) => normal(text) === normal(chosen.name),
        ),
    );
    if (ownMatches.length > 0) flags.add('ambiguous_unlisted_product');
    return point;
  });
  const attemptsJudged = rows.coverage.some(
    (item) => item.kind === 'step_attempted' && item.outcome === 'judged',
  );
  const attemptedSteps = new Set(
    dataPoints
      .filter(
        (point) =>
          point.kind === 'step_attempted' &&
          point.matchedAlternativeKey !== null,
      )
      .map((point) => point.subjectStepKey),
  );
  const hostVisitRow = dataPoints.find(
    (point) => point.kind === 'company_host_visited',
  );
  const hostVisitRecordedFalse =
    hostVisitRow !== undefined &&
    hostVisitRow.eventId == null &&
    hostVisitRow.subjectHost == null &&
    hostVisitRow.subjectStepSeq === null;
  let sawOwnDocsOrErrorHost = false;
  for (const point of dataPoints) {
    if (
      attemptsJudged &&
      point.kind === 'step_succeeded' &&
      point.matchedAlternativeKey !== null &&
      !attemptedSteps.has(point.subjectStepKey)
    )
      flags.add('succeeded_without_attempt');
    if (point.kind === 'product_error' && point.faultClass === null)
      flags.add('unclassified_product_error');
    if (
      (point.kind === 'visited_docs' &&
        point.subjectProduct?.kind === 'workspace_product') ||
      (point.kind === 'product_error' && point.subjectHost != null)
    )
      sawOwnDocsOrErrorHost = true;
  }
  if (hostVisitRecordedFalse && sawOwnDocsOrErrorHost)
    flags.add('docs_or_error_without_host_visit');
  return { rows: { ...rows, dataPoints }, flags: [...flags] };
}
