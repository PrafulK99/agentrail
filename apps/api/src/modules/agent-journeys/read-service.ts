import type { BlobStore } from '@agentrail/blob-storage';
import type {
  AgentJourney,
  AgentJourneyList,
  AgentJourneySummary,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import { readJourney } from './journey-reading.js';
import { readNewestRecord } from './record-store.js';
import {
  findListedCompanyByDomain,
  findShownJourney,
  listShownJourneys,
  type JourneyRow,
} from './repository.js';

/** Journeys as anyone reads them: never one our side failed. */
export interface JourneyReadService {
  /** Undefined when no listed company has this domain. */
  list(domain: string): Promise<AgentJourneyList | undefined>;
  /** Undefined when no journey anyone may see has this id. */
  journey(journeyId: string): Promise<AgentJourney | undefined>;
}

function summaryOf(row: JourneyRow): AgentJourneySummary {
  // A failed journey is never read: the queries leave it out.
  if (row.ending === 'failed')
    throw new InvariantViolationError(
      `journey ${row.id} failed and was read anyway`,
    );
  return {
    id: row.id,
    task: row.task,
    state: row.state,
    ending: row.ending,
    createdAt: row.created_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
  };
}

export function createJourneyReadService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly store: BlobStore;
}): JourneyReadService {
  return {
    async list(domain) {
      const company = await findListedCompanyByDomain(deps.database, domain);
      if (!company) return undefined;
      const rows = await listShownJourneys(deps.database, company.id);
      return { items: rows.map(summaryOf) };
    },

    async journey(journeyId) {
      const row = await findShownJourney(deps.database, journeyId);
      if (!row) return undefined;
      const record = await readNewestRecord(deps.store, journeyId);
      const reading = record
        ? readJourney(record, row.company_domain)
        : undefined;
      return {
        ...summaryOf(row),
        companyDomain: row.company_domain,
        startedAt: row.started_at?.toISOString() ?? null,
        question: row.prompt,
        steps: reading?.steps ?? [],
        facts: reading?.facts ?? {
          openedOwnSite: false,
          pageKinds: [],
          firstFailedStep: null,
        },
      };
    },
  };
}
