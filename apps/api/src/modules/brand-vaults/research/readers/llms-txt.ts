import type { CaptureRequestUrl } from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';

import { hostPathKey, type EntityRef, type Finding } from '../candidate.js';
import { linkKind } from '../discover.js';
import type { ExactReader } from './index.js';
import { companyOwner, urlPath } from './parse.js';

// `- [Quickstart](https://docs.example.com/quickstart.md): Try it in 5 minutes`
const LINK = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)(?::\s*([^\n]+))?/g;

/**
 * An `llms.txt`. Each link on the
 * company's own domain is a key page of the docs the file describes, keyed
 * by the file's host and folder, and a document for the next round, asked
 * for by its kind so a linked OpenAPI document or nested `llms.txt` reaches
 * its exact reader instead of the extraction questions. The
 * company's own file makes the docs the company's.
 */
export const llmsTxtReader: ExactReader = {
  name: 'llms-txt',
  origin: 'file',
  accepts(document) {
    return /\/llms(-full)?\.txt$/.test(urlPath(document.url) ?? '');
  },
  read(document, context) {
    const docsKey = hostPathKey(new URL('.', document.finalUrl).toString());
    if (docsKey === null) return { findings: [], urls: [], packages: [] };
    const docs: EntityRef = { kind: 'docs', key: docsKey };
    const findings: Finding[] = [];
    const urls: CaptureRequestUrl[] = [];
    const seen = new Set<string>();
    for (const match of document.text.matchAll(LINK)) {
      const [, title, url, description] = match;
      if (title === undefined || url === undefined) continue;
      if (
        registrableDomain(url, { privateSuffixes: true }) !== context.domain ||
        seen.has(url)
      )
        continue;
      seen.add(url);
      const purpose = description
        ? `${title.trim()}: ${description.trim()}`
        : title.trim();
      findings.push({
        entity: docs,
        attribute: 'key_page',
        value: { url, purpose },
        link: null,
      });
      // Only the lists and exact formats it links to are captured (a nested
      // llms.txt, an OpenAPI file, an MCP card). Its pages are read only when
      // a top job cites them: capturing every page
      // Mailer's llms.txt lists was 428 fetches a run.
      const kind = linkKind(url);
      if (kind !== 'page') urls.push({ url, kind });
    }
    if (findings.length > 0)
      findings.push(...companyOwner(docs, document, context));
    return { findings, urls, packages: [] };
  },
};
