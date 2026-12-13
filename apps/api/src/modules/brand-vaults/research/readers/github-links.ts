import { registrableDomain } from '@agentrail/contracts/registrable-domain';

import { type Finding } from '../candidate.js';
import type { ExactReader } from './index.js';
import { companyRef } from './parse.js';

/** The company's own pages a GitHub link on is read from. */
const OWN_PAGE_KINDS: ReadonlySet<string> = new Set([
  'homepage',
  'llms_txt',
  'change_file',
  'page',
  'capability_source',
]);

/**
 * An organisation's or repository's address on GitHub; the first segment is
 * its owner, in GitHub's own characters (letters, digits, hyphens), so a
 * full stop after a link in prose is no part of it.
 */
const GITHUB_LINK = /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]+)/gi;

/**
 * Whether an organisation is named for the company: the company's domain
 * label is one of its hyphen-separated words (`cloudflare`, `mailer`,
 * `shopco-sh`). Stricter than a package's name (`carriesCompanyName`), since
 * an organisation vouches for every package in it: a `micro` label must not
 * make `microsoft`, and so Playwright, the company's.
 */
function namedForCompany(org: string, domain: string): boolean {
  const label = domain.split('.')[0]?.toLowerCase();
  return label !== undefined && org.split('-').includes(label);
}

/** github.com's own pages, never an organisation. */
const GITHUB_PATHS: ReadonlySet<string> = new Set([
  'about',
  'apps',
  'enterprise',
  'features',
  'login',
  'marketplace',
  'orgs',
  'pricing',
  'security',
  'site',
  'sponsors',
  'topics',
]);

/**
 * The company's GitHub organisation from the links on its own pages, beside
 * the homepage's JSON-LD: an organisation a page links to and that is named
 * for the company (`namedForCompany`), so the verifier links back
 * a CLI named otherwise from its repository (Cloudflare's `wrangler`, in
 * `cloudflare/workers-sdk`). A guide's link to another company's repository
 * (`nrwl/nx` on Buildrunner's Nx page) names no organisation of the company.
 */
export const githubLinksReader: ExactReader = {
  name: 'github-links',
  origin: 'page',
  accepts(document) {
    return (
      document.source === 'public' &&
      OWN_PAGE_KINDS.has(document.kind) &&
      /github\.com\//i.test(document.text)
    );
  },
  read(document, context) {
    if (
      registrableDomain(document.finalUrl, { privateSuffixes: true }) !==
      context.domain
    )
      return { findings: [], urls: [], packages: [] };
    const orgs = new Set<string>();
    for (const [, owner = ''] of document.text.matchAll(GITHUB_LINK)) {
      const org = owner.toLowerCase();
      if (!GITHUB_PATHS.has(org) && namedForCompany(org, context.domain))
        orgs.add(org);
    }
    const findings: Finding[] = [...orgs].map((org) => ({
      entity: companyRef(context),
      attribute: 'github_org',
      value: { org },
      link: null,
    }));
    return { findings, urls: [], packages: [] };
  },
};
