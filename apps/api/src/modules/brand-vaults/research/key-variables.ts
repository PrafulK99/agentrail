import type { Candidate, EntityRef } from './candidate.js';
import { hostPathKey } from './candidate.js';

/**
 * A page's key variable is read with the address of the request that carries
 * it (`key-variable`, extraction.ts), and keyed by that address. The API it
 * works on is the one whose base URL the address starts with — context.dev's
 * quickstart sends `CONTEXT_DEV_API_KEY` to
 * `https://api.context.dev/v1/web/scrape`, and its OpenAPI file's API is
 * `https://api.context.dev/v1` — so the variable moves onto that API, the
 * longest such base winning. A variable no read API's base URL matches stays
 * on its own address.
 */
export function linkKeyVariables(
  candidates: readonly Candidate[],
): Candidate[] {
  const bases: { api: EntityRef; base: string }[] = [];
  for (const candidate of candidates) {
    if (candidate.entity.kind !== 'api' || candidate.attribute !== 'base_url')
      continue;
    const base = hostPathKey(String(candidate.value.url));
    if (base !== null) bases.push({ api: candidate.entity, base });
  }
  return candidates.map((candidate) => {
    if (
      candidate.attribute !== 'key_variable' ||
      candidate.entity.kind !== 'api'
    )
      return candidate;
    const address = candidate.entity.key;
    let target: { api: EntityRef; base: string } | undefined;
    for (const entry of bases) {
      const starts =
        address === entry.base || address.startsWith(`${entry.base}/`);
      if (
        starts &&
        (target === undefined || entry.base.length > target.base.length)
      )
        target = entry;
    }
    // On the API itself, so no link: a fact never links its own entity
    // (`brand_facts_value_entity_self_check`; context.dev's research failed
    // on it at publish, 2026-11-08).
    return target === undefined
      ? candidate
      : { ...candidate, entity: target.api, link: null };
  });
}
