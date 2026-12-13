import type { SiteEvidence } from '@agentrail/agent-readiness';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  CompanyCategoryProviderError,
  type CompanyCategoryWriter,
} from '../../ports/readiness-company-category.js';
import {
  findScanCompany,
  listCategoryChoices,
} from './public-scan-repository.js';
import type { ScanRef } from './scan-lifecycle.js';
import { modelOf, type Routed } from './model-route.js';
import { ReadinessSettingNotSetError } from './setting-not-set-error.js';

/**
 * A community company's category and name, from the homepage its public scan
 * read. Asked only for what the company still lacks: a
 * category, or a name other than its domain. A workspace scan has no company
 * and asks nothing.
 */

/** What the homepage gave; each is null when there is nothing to fill. */
export interface CompanyDetails {
  readonly categoryId: string | null;
  readonly name: string | null;
}

/**
 * The details; or, when there are none to fill, the failure behind that,
 * for the job to log and report, or the homepage's cause when it could not be
 * read. Nothing at all when the company lacks nothing, or the scan is a
 * workspace's.
 */
export type CompanyDetailsOutcome =
  | { readonly details: CompanyDetails; readonly error: null }
  | {
      readonly details: null;
      readonly error:
        CompanyCategoryProviderError | ReadinessSettingNotSetError;
    }
  | { readonly details: null; readonly cause: string; readonly error: null }
  | null;

export interface ReadinessCompanyCategoryService {
  /**
   * A provider failure no retry can fix -- or a retriable one on the job's
   * last attempt -- comes back as no details, with the failure; a retriable
   * one before that is thrown, for the job to ask again. Anything
   * else is thrown.
   */
  ask(
    scan: ScanRef,
    evidence: SiteEvidence,
    lastAttempt: boolean,
  ): Promise<CompanyDetailsOutcome>;
}

export function createReadinessCompanyCategoryService(deps: {
  readonly database: DatabaseRuntime['db'];
  /** The route, `provider:model`. */
  readonly model: string;
  readonly writer: Routed<CompanyCategoryWriter>;
}): ReadinessCompanyCategoryService {
  return {
    async ask(scan, evidence, lastAttempt) {
      if (scan.owner !== 'public') return null;
      const company = await findScanCompany(deps.database, scan);
      // Only what is still missing is asked for.
      const wants = {
        category: company.category_id === null,
        name: company.name === company.domain,
      };
      if (!wants.category && !wants.name) return null;
      if (!evidence.homepage.readable)
        return {
          details: null,
          cause: evidence.homepage.cause,
          error: null,
        };
      const { writer } = deps;
      if ('notSet' in writer)
        return {
          details: null,
          error: new ReadinessSettingNotSetError(
            'Naming and categorising the company',
            writer.notSet,
          ),
        };
      const categories = await listCategoryChoices(deps.database);
      try {
        const answer = await writer.write(modelOf(deps.model), {
          domain: company.domain,
          title: evidence.homepage.title,
          text: evidence.homepage.text,
          categories,
        });
        const category = categories.find(
          ({ name }) => name === answer.category,
        );
        return {
          details: {
            categoryId: wants.category ? (category?.id ?? null) : null,
            name: wants.name ? answer.name : null,
          },
          error: null,
        };
      } catch (error: unknown) {
        if (!(error instanceof CompanyCategoryProviderError)) throw error;
        if (error.retriable && !lastAttempt) throw error;
        return { details: null, error };
      }
    },
  };
}
