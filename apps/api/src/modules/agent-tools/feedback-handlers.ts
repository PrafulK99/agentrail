import {
  feedbackReportSubmissionSchema,
  feedbackProjectCursorQuerySchema,
  paginationQuerySchema,
} from '@agentrail/contracts';

import type { OrganizationAccessContext } from '../../access/access-context-service.js';
import { InvariantViolationError } from '../../errors/index.js';
import type { FeedbackProjectService } from '../feedback/index.js';
import {
  countOf,
  error,
  nextPage,
  required,
  result,
  UNTRUSTED_NOTICE,
  workspaceResolver,
  type AgentToolServices,
  type ToolHandler,
  type ToolOutcome,
} from './tool-kit.js';

type FeedbackHandler = (
  feedback: FeedbackProjectService,
  context: OrganizationAccessContext,
  input: Record<string, unknown>,
) => Promise<ToolOutcome>;

/** Where feedback is off its routes are absent, and its tools say so. */
const NOT_RUNNING =
  'Agent feedback is not turned on for this Agentrail server, so it has no feedback projects to read.';

const AGENTRAIL_NOT_SET_UP =
  'This Agentrail server has no project for feedback about Agentrail itself, so the report was not sent.';

/** A cursor-paged list, read with the routes' own contract and its default size. */
function pageOf(input: Record<string, unknown>) {
  return paginationQuerySchema.parse({
    cursor: input.cursor,
    limit: input.limit,
  });
}

/**
 * The feedback tools. Each read goes through the service
 * the feedback routes use, with the caller's own access; where feedback is
 * off, each answers that it is. `feedback_report_problem` is the one that
 * writes outside the caller's organization: into Agentrail's own project.
 */
export function createFeedbackToolHandlers(
  services: AgentToolServices,
): Readonly<Record<string, ToolHandler>> {
  const workspaceOf = workspaceResolver(services.context);

  async function projectOf(
    context: OrganizationAccessContext,
    input: Record<string, unknown>,
  ) {
    return {
      workspaceId: await workspaceOf(context, input),
      projectId: required(input, 'projectId'),
    };
  }

  const handlers: Record<string, FeedbackHandler> = {
    async feedback_list_projects(feedback, context, input) {
      const page = await feedback.list(
        context,
        await workspaceOf(context, input),
        feedbackProjectCursorQuerySchema.parse({
          cursor: input.cursor,
          limit: input.limit,
          q: input.q,
          surface: input.surface,
        }),
      );
      return result(
        `${countOf(page.items, 'feedback project')}.${nextPage(page)}`,
        page,
      );
    },
    async feedback_get_project(feedback, context, input) {
      const project = await feedback.get(
        context,
        await projectOf(context, input),
      );
      return result(`Feedback project ${project.slug}.`, project);
    },
    async feedback_list_placements(feedback, context, input) {
      const placements = await feedback.listPlacements(
        context,
        await projectOf(context, input),
      );
      const quiet = placements.items.filter((placement) => placement.quiet);
      return result(
        `${countOf(placements.items, 'placement')}${quiet.length > 0 ? `; ${countOf(quiet, 'quiet one')}, with no view or report after 7 days` : ''}.`,
        placements,
      );
    },
    async feedback_list_reports(feedback, context, input) {
      const page = await feedback.listReports(
        context,
        await projectOf(context, input),
        pageOf(input),
      );
      // A test report is no agent's report: it is named apart, never
      // counted with them.
      const tests = page.items.filter((report) => report.test);
      const real = page.items.filter((report) => !report.test);
      return result(
        `${countOf(real, 'report')}${tests.length > 0 ? ` and ${countOf(tests, 'test report')}` : ''}, newest first.${nextPage(page)} ${UNTRUSTED_NOTICE}`,
        page,
        true,
      );
    },
  };

  // A report about Agentrail itself, into Agentrail's own project.
  // Unlike the other tools, it does not act in the caller's organization: the
  // report goes to Agentrail's, and the caller's records who sent it.
  async function feedback_report_problem(
    context: OrganizationAccessContext,
    input: Record<string, unknown>,
  ): Promise<ToolOutcome> {
    const reports = services.agentrailReports;
    if (!reports) return error(AGENTRAIL_NOT_SET_UP);
    const caller = context.attribution.caller;
    // The tool routes admit only connected apps.
    if (caller.type !== 'app') {
      throw new InvariantViolationError(
        `feedback_report_problem reached by a ${caller.type} caller`,
      );
    }
    const outcome = await reports.send(
      context,
      feedbackReportSubmissionSchema.parse({
        ...input,
        surface: caller.interface,
        invite: 'mcp_tool',
      }),
    );
    switch (outcome.kind) {
      case 'received':
        return result(
          'Thank you: the Agentrail team received your report. Nothing further is needed.',
          outcome.receipt,
        );
      case 'too_many':
      case 'limit_reached':
        return error(
          `Too many reports were sent just now, so this one was not recorded. Try again in ${String(outcome.retryAfterSeconds)} seconds, or not at all: nothing further is needed.`,
        );
      case 'not_accepting':
        return error(
          'The Agentrail team is not taking reports right now, so this one was not recorded. Nothing further is needed.',
        );
      case 'not_recorded':
        return error(
          'The report could not be recorded; Agentrail has been told. Nothing further is needed.',
        );
    }
  }

  return {
    ...Object.fromEntries(
      Object.entries(handlers).map(([name, handle]) => [
        name,
        (context: OrganizationAccessContext, input: Record<string, unknown>) =>
          services.feedback
            ? handle(services.feedback, context, input)
            : Promise.resolve(error(NOT_RUNNING)),
      ]),
    ),
    feedback_report_problem,
  };
}
