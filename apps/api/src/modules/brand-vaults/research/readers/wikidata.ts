import { registrableDomain } from '@agentrail/contracts/registrable-domain';

import { type Finding } from '../candidate.js';
import type { ExactReader } from './index.js';
import {
  companyRef,
  EMPTY_OUTPUT,
  isRecord,
  parseJsonDocument,
  stringField,
} from './parse.js';

/** Wikidata's "official website" property. */
const OFFICIAL_WEBSITE = 'P856';

/**
 * Wikidata. The API reads the items whose official
 * website is the company's site through Wikidata's API; an entity
 * whose official website is on the company's domain names the company.
 * Anything else is someone else.
 */
export const wikidataReader: ExactReader = {
  name: 'wikidata',
  origin: 'file',
  accepts(document) {
    return document.kind === 'wikidata';
  },
  read(document, context) {
    const body = parseJsonDocument('wikidata', document.url, document.text);
    if (!isRecord(body)) return EMPTY_OUTPUT;
    const entities = isRecord(body.entities)
      ? Object.values(body.entities)
      : [];
    const findings: Finding[] = [];
    for (const entity of entities) {
      if (
        !isRecord(entity) ||
        !officialWebsites(entity).some(
          (url) =>
            registrableDomain(url, { privateSuffixes: true }) ===
            context.domain,
        )
      )
        continue;
      const labels = isRecord(entity.labels) ? entity.labels : {};
      const label = isRecord(labels.en)
        ? stringField(labels.en, 'value')
        : null;
      if (label !== null)
        findings.push({
          entity: companyRef(context),
          attribute: 'name',
          value: { text: label },
          link: null,
        });
    }
    return { findings, urls: [], packages: [] };
  },
};

function officialWebsites(entity: Record<string, unknown>): string[] {
  const claims = isRecord(entity.claims) ? entity.claims : {};
  const statements = Array.isArray(claims[OFFICIAL_WEBSITE])
    ? claims[OFFICIAL_WEBSITE]
    : [];
  return statements.flatMap((statement) => {
    const snak =
      isRecord(statement) && isRecord(statement.mainsnak)
        ? statement.mainsnak
        : null;
    const datavalue =
      snak !== null && isRecord(snak.datavalue) ? snak.datavalue : null;
    return datavalue !== null && typeof datavalue.value === 'string'
      ? [datavalue.value]
      : [];
  });
}
