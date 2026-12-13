import type {
  FeedbackReportReceipt,
  FeedbackReportSubmission,
} from '@agentrail/contracts';

import type { OrganizationAccessContext } from '../../access/access-context-service.js';
import { auditWriter } from '../../audit/audit-writer.js';
import type { FeedbackSubmissionService } from './submission-service.js';

/** 's limit for one sender, here one person through their agents. */
const REPORTS_PER_MINUTE = 30;
const MINUTE_MS = 60_000;
const REPORT_SENT = 'feedback.agentrail_report_sent';

/**
 * `AGENTRAIL_FEEDBACK_SLUG` names no project that takes reports: only an
 * operator can fix it, so it is reported, and the agent is told its report
 * was not recorded.
 */
export class AgentrailFeedbackUnavailableError extends Error {
  override readonly name = 'AgentrailFeedbackUnavailableError';
}

export type AgentrailReportOutcome =
  | { readonly kind: 'received'; readonly receipt: FeedbackReportReceipt }
  | { readonly kind: 'too_many'; readonly retryAfterSeconds: number }
  | { readonly kind: 'limit_reached'; readonly retryAfterSeconds: number }
  | { readonly kind: 'not_accepting' }
  | { readonly kind: 'not_recorded' };

/** Reports about Agentrail itself, from any member's agent. */
export interface AgentrailReportService {
  send(
    context: OrganizationAccessContext,
    report: FeedbackReportSubmission,
  ): Promise<AgentrailReportOutcome>;
}

export function createAgentrailReportService(input: {
  submission: FeedbackSubmissionService;
  /** Agentrail's own project, from `AGENTRAIL_FEEDBACK_SLUG`. */
  slug: string;
  reportFailure: (error: Error) => void;
  now?: () => Date;
}): AgentrailReportService {
  const { submission, slug, reportFailure, now = () => new Date() } = input;
  // When each person's recent reports were sent, held in memory for their
  // minute only, as the address limit holds addresses.
  const sent = new Map<string, number[]>();
  let sweptAt = 0;

  /**
   * Forgets everyone with nothing sent in the last minute, at most once a
   * minute, so the map holds only people sending now.
   */
  function sweep(at: number) {
    if (at - sweptAt < MINUTE_MS) return;
    sweptAt = at;
    for (const [userId, times] of sent) {
      const latest = times.at(-1);
      if (latest === undefined || latest <= at - MINUTE_MS) sent.delete(userId);
    }
  }

  /** Seconds until the person may send again, or null when they may now. */
  function admit(userId: string): number | null {
    const at = now().getTime();
    sweep(at);
    const recent = (sent.get(userId) ?? []).filter(
      (time) => time > at - MINUTE_MS,
    );
    const oldest = recent[0];
    if (recent.length >= REPORTS_PER_MINUTE && oldest !== undefined) {
      sent.set(userId, recent);
      return Math.max(1, Math.ceil((oldest + MINUTE_MS - at) / 1_000));
    }
    sent.set(userId, [...recent, at]);
    return null;
  }

  return {
    async send(context, report) {
      const wait = admit(context.userId);
      if (wait !== null) return { kind: 'too_many', retryAfterSeconds: wait };
      // The report goes to Agentrail's own project; who sent it is recorded
      // in the sender's organization, with the app and interface, in the
      // report's own transaction (agent-interfaces §13).
      const outcome = await submission.forwardFromAgentrail(
        slug,
        report,
        (tx, receipt) =>
          auditWriter.append(tx, {
            orgId: context.orgId,
            attribution: context.attribution,
            action: REPORT_SENT,
            resourceType: 'feedback_report',
            resourceId: receipt.id,
            metadata: { repeat: receipt.repeat },
            correlationId: null,
          }),
      );
      switch (outcome.kind) {
        case 'accepted':
        case 'repeated':
          return { kind: 'received', receipt: outcome.receipt };
        case 'limit_reached':
          return outcome;
        case 'paused':
          return { kind: 'not_accepting' };
        case 'unknown':
          reportFailure(
            new AgentrailFeedbackUnavailableError(
              'AGENTRAIL_FEEDBACK_SLUG names no feedback project',
            ),
          );
          return { kind: 'not_recorded' };
        case 'closed':
          reportFailure(
            new AgentrailFeedbackUnavailableError(
              'AGENTRAIL_FEEDBACK_SLUG names a feedback project that no longer takes reports',
            ),
          );
          return { kind: 'not_recorded' };
      }
    },
  };
}
