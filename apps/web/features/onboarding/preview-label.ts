import { domainWithoutSuffix } from '@agentrail/contracts/registrable-domain';
import { domainOf } from '../../lib/logo-dev';
import { onboardingCopy } from './copy';

/**
 * Display only: the name Create workspace will store, from the same shared
 * `domainWithoutSuffix` call (private suffixes on) as the API's
 * companyNameOf (agentrail/apps/api/src/domain/normalize-website.ts), so
 * `app.ledger.example.org` previews Ledgerline, not App.
 */
export function companyFromWebsite(website: string) {
  const host = domainOf(website);
  if (host === undefined) return '';
  const label = domainWithoutSuffix(host, { privateSuffixes: true });
  if (!label) return '';
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function previewCompany(website: string) {
  return companyFromWebsite(website) || onboardingCopy.preview.companyFallback;
}

export function previewWorkspace(website: string) {
  return (
    companyFromWebsite(website) || onboardingCopy.preview.workspaceFallback
  );
}
