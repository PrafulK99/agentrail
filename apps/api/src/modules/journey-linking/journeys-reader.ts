import type {
  JourneyActor,
  JourneyBehaviourView,
  JourneyInspectionRead,
  JourneyListResponse,
  JourneyStepPage,
  JourneySummaryResponse,
} from '@agentrail/contracts';

// Older web bundles use strict response schemas. Negotiate the new fields
// independently of deployment order, including bookmarked historical records.
function legacy<T extends { diagnostic?: boolean | undefined }>(record: T) {
  const value = { ...record };
  delete value.diagnostic;
  return value;
}

/** A journey as a reader from before who runs its agent reads it. */
function withoutOperator<T extends { operator?: string | null | undefined }>(
  record: T,
) {
  const value = { ...record };
  delete value.operator;
  return value;
}

type Reader = { readonly diagnostics: boolean; readonly identity: boolean };

function journeyFor<
  T extends {
    diagnostic?: boolean | undefined;
    operator?: string | null | undefined;
  },
>(record: T, reader: Reader) {
  const read = reader.identity ? record : withoutOperator(record);
  return reader.diagnostics ? read : legacy(read);
}

/** A journey as a reader from before where its first step came from reads it. */
function withoutLocation<T extends { location?: unknown }>(record: T) {
  const value = { ...record };
  delete value.location;
  return value;
}

export function listForReader(
  value: JourneyListResponse,
  reader: Reader & { readonly location: boolean },
) {
  return {
    ...value,
    items: value.items.map((item) => {
      const read = journeyFor(item, reader);
      return reader.location ? read : withoutLocation(read);
    }),
  };
}

export function summaryForReader(
  value: JourneySummaryResponse,
  reader: Reader,
) {
  return {
    ...value,
    recent: value.recent.map((item) => journeyFor(item, reader)),
  };
}

/** A behaviour as a reader from before who runs the agent and the harness's state reads it. */
function withoutIdentity(
  behaviour: JourneyBehaviourView | null,
): JourneyBehaviourView | null {
  if (behaviour === null) return null;
  const value = { ...behaviour };
  delete value.operator;
  delete value.harnessState;
  return value;
}

/** A behaviour as a reader from before the harness's wire reading reads it. */
function withoutWire(
  behaviour: JourneyBehaviourView | null,
): JourneyBehaviourView | null {
  if (behaviour?.harnessState == null) return behaviour;
  const harnessState = { ...behaviour.harnessState };
  delete harnessState.wire;
  delete harnessState.row;
  delete harnessState.alsoDeclared;
  return { ...behaviour, harnessState };
}

/** A behaviour as a reader from before why the wire rows named its harness or none reads it. */
function withoutWireReading(
  behaviour: JourneyBehaviourView | null,
): JourneyBehaviourView | null {
  if (behaviour === null) return null;
  const value = { ...behaviour };
  delete value.wireReading;
  return value;
}

/** A journey as a reader from before the `crawler` kind reads it: an agent. */
function withoutCrawler<T extends { actor: JourneyActor }>(record: T): T {
  if (record.actor.kind !== 'crawler') return record;
  return { ...record, actor: { ...record.actor, kind: 'agent' } };
}

export function inspectionForReader(
  value: JourneyInspectionRead,
  reader: {
    readonly diagnostics: boolean;
    readonly identity: boolean;
    readonly wire: boolean;
    readonly wireReading: boolean;
    readonly crawler: boolean;
  },
) {
  if ('movedTo' in value) return value;
  const identified = !reader.identity
    ? withoutIdentity(value.behaviour)
    : reader.wire
      ? value.behaviour
      : withoutWire(value.behaviour);
  // Its own header: a web build that asks for the wire's reading of a named
  // harness parses strictly and knows no `wireReading`.
  const behaviour = reader.wireReading
    ? identified
    : withoutWireReading(identified);
  // The page reads who runs the agent from its behaviour; the journey's own
  // operator is the list's, and an older strict build that sends the
  // identity header here would refuse it. Its location is the list's too:
  // the page reads each step's own.
  const journey = withoutLocation(
    journeyFor(value.journey, { ...reader, identity: false }),
  );
  return {
    ...value,
    behaviour,
    journey: reader.crawler ? journey : withoutCrawler(journey),
  };
}

type Step = JourneyStepPage['items'][number];

// A step as a reader from before its MCP call and body sizes reads it.
function withoutMcp(step: Step): Step {
  const value = { ...step };
  delete value.mcp;
  if (value.http === null) return value;
  const http = { ...value.http };
  delete http.requestBytes;
  delete http.responseBytes;
  return { ...value, http };
}

// A step as a reader from before a CLI's command reads it.
function withoutCli(step: Step): Step {
  const value = { ...step };
  delete value.cli;
  return value;
}

type Link = JourneyStepPage['links'][number];

// A link as a reader from before the `same_egress` check reads it.
function withoutCliCheck(link: Link): Link {
  return {
    ...link,
    checks: link.checks.map((check) =>
      check.name === 'same_egress'
        ? { ...check, name: 'other_condition' }
        : check,
    ),
  };
}

// A step as a reader from before the `scripted-input` rule reads it: with no driver.
function withoutScriptedInput(step: Step): Step {
  return step.driver?.rule === 'scripted-input'
    ? { ...step, driver: null }
    : step;
}

// A step and a link as a reader from before nested calls read them: joined
// as the model's inferences are.
function withoutNestedCall(step: Step): Step {
  return step.joinedBy === 'nested_call'
    ? { ...step, joinedBy: 'inferred' }
    : step;
}

function withoutNestedCallRule(link: Link): Link {
  return link.rule === 'nested_call' ? { ...link, rule: 'inferred' } : link;
}

export function stepsForReader(
  value: JourneyStepPage,
  reader: {
    readonly diagnostics: boolean;
    readonly mcp: boolean;
    readonly cli: boolean;
    readonly scriptedInput: boolean;
    readonly nestedCall: boolean;
  },
) {
  const items = value.items
    .map((step) => (reader.diagnostics ? step : legacy(step)))
    .map((step) => (reader.mcp ? step : withoutMcp(step)))
    .map((step) => (reader.cli ? step : withoutCli(step)))
    .map((step) => (reader.scriptedInput ? step : withoutScriptedInput(step)))
    .map((step) => (reader.nestedCall ? step : withoutNestedCall(step)));
  return {
    ...value,
    items,
    links: value.links
      .map((link) => (reader.cli ? link : withoutCliCheck(link)))
      .map((link) => (reader.nestedCall ? link : withoutNestedCallRule(link))),
  };
}
