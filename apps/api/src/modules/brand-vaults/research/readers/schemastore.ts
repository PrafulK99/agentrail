import { registrableDomain } from '@agentrail/contracts/registrable-domain';

import { type EntityRef, type Finding } from '../candidate.js';
import type { ExactReader } from './index.js';
import {
  companyRef,
  EMPTY_OUTPUT,
  isRecord,
  parseJsonDocument,
  stringField,
  urlHost,
} from './parse.js';

/**
 * SchemaStore's catalog. An entry whose
 * schema is published on the company's domain names the company's config
 * files: each file pattern is a marker.
 */
export const schemastoreReader: ExactReader = {
  name: 'schemastore',
  origin: 'file',
  accepts(document) {
    return (
      urlHost(document.url) === 'www.schemastore.org' &&
      /catalog\.json$/.test(document.url)
    );
  },
  read(document, context) {
    const catalog = parseJsonDocument(
      'schemastore',
      document.url,
      document.text,
    );
    if (!isRecord(catalog) || !Array.isArray(catalog.schemas))
      return EMPTY_OUTPUT;
    const findings: Finding[] = [];
    for (const schema of catalog.schemas) {
      if (!isRecord(schema)) continue;
      const url = stringField(schema, 'url');
      if (
        url === null ||
        registrableDomain(url, { privateSuffixes: true }) !== context.domain
      )
        continue;
      const patterns = Array.isArray(schema.fileMatch) ? schema.fileMatch : [];
      for (const pattern of patterns) {
        if (typeof pattern !== 'string') continue;
        const marker: EntityRef = {
          kind: 'marker',
          key: `config_file:${pattern}`,
        };
        findings.push(
          {
            entity: marker,
            attribute: 'pattern',
            value: { kind: 'config_file', text: pattern },
            link: null,
          },
          {
            entity: marker,
            attribute: 'belongs_to',
            value: {},
            link: companyRef(context),
          },
        );
      }
    }
    return { findings, urls: [], packages: [] };
  },
};
