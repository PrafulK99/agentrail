import {
  agentReadinessResourceMapFiltersSchema,
  agentReadinessFixRequestSchema,
  agentReadinessSettingsRequestSchema,
  paginationQuerySchema,
  type AgentReadinessObservation,
  type AgentReadinessScanDetail,
} from '@agentrail/contracts';

import type { OrganizationAccessContext } from '../../access/access-context-service.js';
import type { ReadinessServices } from '../agent-readiness/index.js';
import type { ReadOutcome } from '../agent-readiness/read-service.js';
import { EVIDENCE_EXCERPT_CHARACTERS } from './readiness-catalog.js';
import {
  countOf,
  error,
  nextPage,
  offsetOf,
  required,
  result,
  UNTRUSTED_NOTICE,
  workspaceResolver,
  type AgentToolServices,
  type ToolHandler,
  type ToolOutcome,
} from './tool-kit.js';
import { adminOf, bodyOf } from './write-handlers.js';

type ReadinessHandler = (
  readiness: ReadinessServices,
  context: OrganizationAccessContext,
  input: Record<string, unknown>,
) => Promise<ToolOutcome>;

/** Where readiness does not run its routes are absent, and its tools say so. */
const NOT_RUNNING =
  'Agent readiness does not run on this Agentrail server, so it has no readiness settings or scans to work with.';

const NOT_SCORED =
  'has no result: only a finished scan has one, and a scan still going has it once it ends.';

/** A cursor-paged list, read with the routes' own contract and its default size. */
function pageOf(input: Record<string, unknown>) {
  return paginationQuerySchema.parse({
    cursor: input.cursor,
    limit: input.limit,
  });
}

/**
 * One window of a piece of evidence: the response body from `from`,
 * and the payload whole when its JSON fits in a window, else the same window
 * of its JSON. A page's body, or its text as a browser rendered it, can be any
 * length.
 */
export function evidenceWindow(
  observation: AgentReadinessObservation,
  from: number,
): Record<string, unknown> {
  const end = from + EVIDENCE_EXCERPT_CHARACTERS;
  const { response, payload, ...rest } = observation;
  const text = response.text;
  // Absent when the observation carries no payload at all.
  const payloadJson = JSON.stringify(payload) as string | undefined;
  const payloadFits =
    payloadJson === undefined ||
    payloadJson.length <= EVIDENCE_EXCERPT_CHARACTERS;
  const more =
    (text !== null && text.length > end) ||
    (!payloadFits && payloadJson.length > end);
  return {
    ...rest,
    response: {
      ...response,
      text: text === null ? null : text.slice(from, end),
    },
    responseTextLength: text === null ? null : text.length,
    ...(payloadFits
      ? { payload }
      : {
          payloadJsonExcerpt: payloadJson.slice(from, end),
          payloadJsonLength: payloadJson.length,
        }),
    nextCursor: more ? String(end) : null,
  };
}

/** Checks whose detail, fix and findings a summary leaves out: they passed whole or did not apply. */
const SETTLED_CHECKS: ReadonlySet<string> = new Set([
  'passed',
  'not_applicable',
]);

/**
 * A scan as `view: summary` returns it: the score, layers and coverage, and
 * every check, with what it looked at, its detail, fix steps and finding ids
 * only where it did not pass; no per-resource findings and no earlier check
 * families. The whole result grows with the pages a scan read, and a scan of
 * 1,669 pages was too large for the chat on every read (prod, 2026-11-25).
 */
export function scanSummary(
  detail: AgentReadinessScanDetail,
): Record<string, unknown> {
  const { result } = detail;
  if (result === null) return detail;
  return {
    scan: detail.scan,
    result: {
      method: result.method,
      scanKind: result.scanKind,
      score: result.score,
      grade: result.grade,
      summary: result.summary,
      layers: result.layers,
      pageCoverage: result.pageCoverage,
      checks: result.checks.map((check) =>
        SETTLED_CHECKS.has(check.status)
          ? {
              id: check.id,
              name: check.name,
              layer: check.layer,
              tier: check.tier,
              label: check.label,
              bonus: check.bonus,
              status: check.status,
              earned: check.earned,
              points: check.points,
            }
          : check,
      ),
    },
  };
}

/**
 * The readiness tools. Each acts through the services readiness's routes use;
 * where readiness does not run, each answers that it does not.
 */
export function createReadinessToolHandlers(
  services: AgentToolServices,
): Readonly<Record<string, ToolHandler>> {
  const workspaceOf = workspaceResolver(services.context);

  async function scanOf(
    context: OrganizationAccessContext,
    input: Record<string, unknown>,
  ) {
    return {
      workspaceId: await workspaceOf(context, input),
      scanId: required(input, 'scanId'),
    };
  }

  /** A read as the tool's answer, refused as the route refuses it. */
  function answer<T>(
    outcome: ReadOutcome<T>,
    refusals: { notFound: string; notScored: string },
    read: (value: T) => ToolOutcome,
  ): ToolOutcome {
    if (outcome.kind === 'not_found') return error(refusals.notFound);
    if (outcome.kind === 'not_scored') return error(refusals.notScored);
    return read(outcome.value);
  }

  const handlers: Record<string, ReadinessHandler> = {
    async readiness_get_settings(readiness, context, input) {
      const settings = await readiness.settings.read(
        context,
        await workspaceOf(context, input),
      );
      return result(
        `Readiness is ${settings.enabled ? 'on' : 'off'}: a scheduled scan every ${String(settings.intervalDays)} days, of the website and ${countOf(settings.urls, 'URL')} beside it.`,
        settings,
      );
    },
    async readiness_update_settings(readiness, context, input) {
      const settings = await readiness.settings.save(
        adminOf(context),
        await workspaceOf(context, input),
        bodyOf(agentReadinessSettingsRequestSchema, input),
      );
      return result(
        `Saved the readiness settings.${settings.enabled ? ' A scan starts unless one is in progress; follow it with readiness_list_scans.' : ' Readiness is off: no scan runs until it is on.'}`,
        settings,
      );
    },
    async readiness_start_scan(readiness, context, input) {
      const outcome = await readiness.scans.scanNow(
        context,
        await workspaceOf(context, input),
      );
      if (outcome.kind === 'off') {
        return error(
          'Readiness is off for this workspace. An Admin turns it on with readiness_update_settings.',
        );
      }
      return result(
        `${outcome.kind === 'started' ? 'Started readiness scan' : 'Readiness scan already in progress:'} ${outcome.scan.id}. Follow it with readiness_get_scan until its state is ended.`,
        outcome.scan,
      );
    },
    async readiness_list_scans(readiness, context, input) {
      const page = await readiness.read.list(
        context,
        await workspaceOf(context, input),
        pageOf(input),
      );
      return result(
        `${countOf(page.items, 'readiness scan')}.${nextPage(page)}`,
        page,
      );
    },
    async readiness_get_scan(readiness, context, input) {
      const scan = await scanOf(context, input);
      return answer(
        await readiness.read.detail(context, scan),
        {
          notFound: `No readiness scan ${scan.scanId} in this workspace.`,
          notScored: `Readiness scan ${scan.scanId} ${NOT_SCORED}`,
        },
        (detail) =>
          result(
            detail.result
              ? `Readiness scan ${scan.scanId}: score ${String(detail.result.score)} (${detail.result.grade}), ${countOf(detail.result.findings, 'finding')}. ${UNTRUSTED_NOTICE}`
              : `Readiness scan ${scan.scanId} is ${detail.scan.state} and has no result yet.`,
            input.view === 'summary' ? scanSummary(detail) : detail,
            // Resource URLs and ending causes come from the scanned site.
            true,
          ),
      );
    },
    async readiness_get_resource_map(readiness, context, input) {
      const scan = await scanOf(context, input);
      return answer(
        await readiness.read.resourceMap(context, scan, {
          ...pageOf(input),
          ...agentReadinessResourceMapFiltersSchema.parse({
            host: input.host,
            fetched: input.fetched,
            q: input.q,
          }),
        }),
        {
          notFound: `No readiness scan ${scan.scanId} in this workspace.`,
          notScored: `Readiness scan ${scan.scanId} ${NOT_SCORED}`,
        },
        (map) =>
          result(
            `${countOf(map.items, 'row')} of ${String(map.total)}.${nextPage(map)} ${UNTRUSTED_NOTICE}`,
            map,
            true,
          ),
      );
    },
    async readiness_get_evidence(readiness, context, input) {
      const scan = await scanOf(context, input);
      const evidenceId = required(input, 'evidenceId');
      const from = offsetOf(input);
      return answer(
        await readiness.read.evidence(context, { ...scan, evidenceId }),
        {
          notFound: `No evidence ${evidenceId} in readiness scan ${scan.scanId} of this workspace.`,
          notScored: `Readiness scan ${scan.scanId} ${NOT_SCORED}`,
        },
        (observation) => {
          const window = evidenceWindow(observation, from);
          return result(
            `Evidence ${evidenceId}, from character ${String(from)}.${window.nextCursor === null ? '' : ' More remain: pass the returned nextCursor as cursor to read on.'} ${UNTRUSTED_NOTICE}`,
            window,
            true,
          );
        },
      );
    },
    async readiness_compare_scans(readiness, context, input) {
      const from = required(input, 'from');
      const to = required(input, 'to');
      return answer(
        await readiness.read.comparison(
          context,
          await workspaceOf(context, input),
          { from, to },
        ),
        {
          notFound: `Readiness scan ${from} or ${to} is not in this workspace.`,
          notScored: `Readiness scan ${from} or ${to} ${NOT_SCORED}`,
        },
        (comparison) =>
          result(
            `From ${from} to ${to}: score ${String(comparison.fromScore)} to ${String(comparison.toScore)}${comparison.methodsDiffer ? ' (scored by different methods)' : `, ${countOf(comparison.checkChanges, 'check')} changed`}; findings: ${String(comparison.appeared.length)} appeared, ${String(comparison.disappeared.length)} disappeared, ${String(comparison.changed.length)} changed, ${String(comparison.notCompared.length)} not compared. ${UNTRUSTED_NOTICE}`,
            comparison,
            true,
          ),
      );
    },
    async readiness_create_fix_prompt(readiness, context, input) {
      const scan = await scanOf(context, input);
      const { findingIds } = bodyOf(agentReadinessFixRequestSchema, input);
      return answer(
        await readiness.read.fixPrompt(context, scan, findingIds),
        {
          notFound: `Readiness scan ${scan.scanId} is not in this workspace, or a findingId is not one of its findings (readiness_get_scan lists them).`,
          notScored: `Readiness scan ${scan.scanId} ${NOT_SCORED}`,
        },
        (prompt) =>
          result(
            `A fix prompt for ${countOf(findingIds, 'finding')}. What the scan captured is quoted in it as untrusted evidence, and it says so.`,
            { prompt },
            true,
          ),
      );
    },
  };

  return Object.fromEntries(
    Object.entries(handlers).map(([name, handle]) => [
      name,
      (context: OrganizationAccessContext, input: Record<string, unknown>) =>
        services.readiness
          ? handle(services.readiness, context, input)
          : Promise.resolve(error(NOT_RUNNING)),
    ]),
  );
}
