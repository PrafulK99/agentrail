import type {
  Observation,
  Assertion,
  CaptureBundle,
} from '@agentrail/readiness-contracts';
import { document, object, result } from './metadata.js';
import { mediaType, unavailable, successful } from '../foundations/http.js';
export interface CatalogLink {
  url: string;
  context: string;
  relation: string;
  type: string | null;
}
export function parseApiCatalog(o: Observation): {
  links: CatalogLink[];
  reason: string | null;
} {
  const p = document(o);
  let reason = p.reason;
  const links: CatalogLink[] = [];
  if (reason) return { links, reason };
  if (
    mediaType(o) !== 'application/linkset+json' ||
    !object(p.value) ||
    !Array.isArray(p.value.linkset) ||
    Object.keys(p.value).length !== 1
  )
    return { links, reason: 'api_catalog.invalid_document' };
  for (const set of p.value.linkset) {
    if (
      !object(set) ||
      (set.anchor !== undefined &&
        (typeof set.anchor !== 'string' ||
          !URL.canParse(set.anchor, o.finalUrl)))
    ) {
      reason = 'api_catalog.invalid_document';
      continue;
    }
    for (const [relation, targets] of Object.entries(set)) {
      if (relation === 'anchor') continue;
      if (!Array.isArray(targets) || !targets.length) {
        reason = 'api_catalog.invalid_document';
        continue;
      }
      for (const target of targets) {
        if (
          !object(target) ||
          typeof target.href !== 'string' ||
          !URL.canParse(target.href, o.finalUrl) ||
          (target.type !== undefined && typeof target.type !== 'string')
        ) {
          reason = 'api_catalog.invalid_document';
          continue;
        }
        links.push({
          url: new URL(target.href, o.finalUrl).href,
          context: new URL(
            typeof set.anchor === 'string' ? set.anchor : '',
            o.finalUrl,
          ).href,
          relation,
          type: typeof target.type === 'string' ? target.type : null,
        });
      }
    }
  }
  return { links, reason };
}
export function inspectApiCatalog(
  o: Observation,
  b: CaptureBundle,
): Assertion[] {
  const p = parseApiCatalog(o);
  let references = p.reason;
  const evidence: Observation[] = [o];
  for (const link of p.links.filter((l) =>
    ['service-desc', 'api-catalog'].includes(l.relation),
  )) {
    const captured = b.observations.find(
      (x) => x.requestedUrl === link.url || x.finalUrl === link.url,
    );
    if (captured) evidence.push(captured);
    if (!captured || unavailable(captured))
      references ??= 'api_catalog.reference_unobserved';
    else if (!successful(captured))
      references = 'api_catalog.invalid_reference';
  }
  const refs = result('required-references', references, o);
  return [
    result('document-schema', p.reason, o),
    { ...refs, evidenceIds: evidence.map((x) => x.id) },
  ];
}
