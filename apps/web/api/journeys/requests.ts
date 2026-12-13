import {
  journeyInspectionReadSchema,
  JOURNEY_CLI_HEADER,
  JOURNEY_DIAGNOSTICS_HEADER,
  JOURNEY_CRAWLER_HEADER,
  JOURNEY_IDENTITY_HEADER,
  JOURNEY_LOCATION_HEADER,
  JOURNEY_MCP_HEADER,
  JOURNEY_NESTED_CALL_HEADER,
  JOURNEY_SCRIPTED_INPUT_HEADER,
  JOURNEY_WIRE_HEADER,
  JOURNEY_WIRE_READING_HEADER,
  JOURNEY_SOURCE_PAYLOAD_CAPTURE_HEADER,
  type JourneyFilterQuery,
  journeyHashKeyReplacedSchema,
  journeyListResponseSchema,
  journeySourceCreateRequestSchema,
  journeySourceCreatedSchema,
  journeySourceListResponseSchema,
  journeySourcePayloadCaptureRequestSchema,
  journeySourceRevocationResponseSchema,
  journeySourceSchema,
  journeyStepPageSchema,
  type JourneySourceCreateRequest,
  type JourneySourceListQuery,
} from '@agentrail/contracts';
import type { Api } from '../client';
import { pageQuery } from '../table-page';

function workspacePath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}`;
}

/** Opts in to each source's `payloadCapture`. */
const PAYLOAD_CAPTURE = { [JOURNEY_SOURCE_PAYLOAD_CAPTURE_HEADER]: 'true' };

function page(limit: number, cursor: string) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);
  return query.toString();
}

// One numbered page of the workspace's journeys the filters match.
export const listJourneys = (
  api: Api,
  workspaceId: string,
  input: { page: number; pageSize: number },
  signal: AbortSignal,
  filters: JourneyFilterQuery,
) =>
  api(
    `${workspacePath(workspaceId)}/journeys?${journeyPage(input, filters)}`,
    journeyListResponseSchema,
    {
      signal,
      headers: {
        [JOURNEY_DIAGNOSTICS_HEADER]: 'true',
        [JOURNEY_IDENTITY_HEADER]: 'true',
        [JOURNEY_LOCATION_HEADER]: 'true',
      },
    },
  );

function journeyPage(
  input: { page: number; pageSize: number },
  filters: JourneyFilterQuery,
) {
  const query = pageQuery(input.page, input.pageSize);
  for (const [key, value] of Object.entries(filters))
    if (value !== undefined) query.set(key, String(value));
  return query.toString();
}

export const getJourneyInspection = (
  api: Api,
  workspaceId: string,
  journeyId: string,
  signal: AbortSignal,
) =>
  api(
    `${workspacePath(workspaceId)}/journeys/${encodeURIComponent(journeyId)}/inspection`,
    journeyInspectionReadSchema,
    {
      signal,
      headers: {
        [JOURNEY_DIAGNOSTICS_HEADER]: 'true',
        [JOURNEY_IDENTITY_HEADER]: 'true',
        [JOURNEY_WIRE_HEADER]: 'true',
        [JOURNEY_WIRE_READING_HEADER]: 'true',
        [JOURNEY_CRAWLER_HEADER]: 'true',
      },
    },
  );

export const listJourneySteps = (
  api: Api,
  workspaceId: string,
  journeyId: string,
  limit: number,
  cursor: string,
  signal: AbortSignal,
) =>
  api(
    `${workspacePath(workspaceId)}/journeys/${encodeURIComponent(journeyId)}/inspection/steps?${page(limit, cursor)}`,
    journeyStepPageSchema,
    {
      signal,
      headers: {
        [JOURNEY_DIAGNOSTICS_HEADER]: 'true',
        [JOURNEY_MCP_HEADER]: 'true',
        [JOURNEY_CLI_HEADER]: 'true',
        [JOURNEY_SCRIPTED_INPUT_HEADER]: 'true',
        [JOURNEY_NESTED_CALL_HEADER]: 'true',
      },
    },
  );

// The filters the Sources table sends; the API matches them before paging.
export type JourneySourceFilters = Pick<
  JourneySourceListQuery,
  'q' | 'state' | 'kind'
>;

export const listJourneySources = (
  api: Api,
  workspaceId: string,
  limit: number,
  cursor: string,
  signal: AbortSignal,
  filters: JourneySourceFilters = {},
) => {
  const query = new URLSearchParams(page(limit, cursor));
  if (filters.q) query.set('q', filters.q);
  if (filters.state) query.set('state', filters.state);
  if (filters.kind) query.set('kind', filters.kind);
  return api(
    `${workspacePath(workspaceId)}/journey-sources?${query.toString()}`,
    journeySourceListResponseSchema,
    { signal, headers: PAYLOAD_CAPTURE },
  );
};

export const createJourneySource = (
  api: Api,
  workspaceId: string,
  input: JourneySourceCreateRequest,
) =>
  api(
    `${workspacePath(workspaceId)}/journey-sources`,
    journeySourceCreatedSchema,
    {
      method: 'POST',
      body: journeySourceCreateRequestSchema.parse(input),
      headers: PAYLOAD_CAPTURE,
    },
  );

export const revokeJourneySource = (
  api: Api,
  workspaceId: string,
  sourceId: string,
) =>
  api(
    `${workspacePath(workspaceId)}/journey-sources/${encodeURIComponent(sourceId)}`,
    journeySourceRevocationResponseSchema,
    { method: 'DELETE' },
  );

// Whether the collector keeps this source's captured MCP and WebMCP payloads.
export const setJourneySourcePayloadCapture = (
  api: Api,
  workspaceId: string,
  sourceId: string,
  payloadCapture: boolean,
) =>
  api(
    `${workspacePath(workspaceId)}/journey-sources/${encodeURIComponent(sourceId)}/payload-capture`,
    journeySourceSchema,
    {
      method: 'PUT',
      body: journeySourcePayloadCaptureRequestSchema.parse({ payloadCapture }),
      headers: PAYLOAD_CAPTURE,
    },
  );

export const replaceJourneyHashKey = (api: Api, workspaceId: string) =>
  api(
    `${workspacePath(workspaceId)}/journey-hash-key`,
    journeyHashKeyReplacedSchema,
    { method: 'POST' },
  );
