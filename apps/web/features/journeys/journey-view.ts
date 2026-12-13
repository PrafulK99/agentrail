import {
  type InspectedJourneyStep,
  type JourneySurface,
  type JourneyOrderEdge,
  type JourneyVisualLink,
} from '@agentrail/contracts';
import { JOURNEY_SURFACES } from '@agentrail/contracts';
import { journeysCopy } from './copy';
import { inspectionCopy as copy } from './inspection-copy';
import type { LoadedJourney } from './loaded-journey';
import { actorName } from './present';

export type ObservedStep = {
  step: InspectedJourneyStep;
  index: number;
  start: number;
  end: number;
  label: string;
  search: string;
};
export type ObservedJourneyView = ReturnType<typeof buildJourneyView>;

export function recordedAction(step: InspectedJourneyStep): string {
  if (step.context.registration !== null)
    return copy.phase(step.context.registration.phase);
  if (step.mcp != null)
    return journeysCopy.mcpCall(
      step.mcp.method,
      step.mcp.name,
      step.mcp.failed,
    );
  if (step.cli?.command != null)
    return journeysCopy.cliCommand(step.cli.name, step.cli.command);
  if (step.http !== null) return `${step.http.method} ${step.http.path}`;
  return journeysCopy.kindLabel(step.kind, step.surface);
}

// A step failed when its answer was an HTTP error or its MCP call said so.
export function stepFailed(step: InspectedJourneyStep): boolean {
  return (step.http?.status ?? 0) >= 400 || step.mcp?.failed === true;
}

export function buildJourneyView(inspection: LoadedJourney) {
  const steps: ObservedStep[] = inspection.steps.map((step, index) => ({
    step,
    index,
    start: Date.parse(step.at),
    end: Date.parse(step.at) + (step.durationMs ?? 0),
    label: recordedAction(step),
    search: [
      recordedAction(step),
      step.http?.host,
      step.service,
      step.eventId,
      step.client,
    ]
      .join(' ')
      .toLowerCase(),
  }));
  const byId = new Map(steps.map((event) => [event.step.eventId, event]));
  const linksById = new Map(
    inspection.visualization.links.map((link) => [link.id, link]),
  );
  const linksByEvent = new Map<string, JourneyVisualLink[]>();
  for (const link of inspection.visualization.links) {
    for (const id of [link.from, link.to]) {
      const existing = linksByEvent.get(id);
      if (existing) existing.push(link);
      else linksByEvent.set(id, [link]);
    }
  }
  const orderByEvent = new Map<string, JourneyOrderEdge[]>();
  for (const edge of inspection.visualization.order.edges) {
    for (const id of [edge.from, edge.to]) {
      const existing = orderByEvent.get(id);
      if (existing) existing.push(edge);
      else orderByEvent.set(id, [edge]);
    }
  }
  const surfaces = new Set(steps.map((event) => event.step.surface));
  return {
    inspection,
    steps,
    byId,
    linksById,
    linksByEvent,
    orderByEvent,
    start: Date.parse(inspection.visualization.startedAt),
    // The graph draws what is read, not the time the rest of the journey took.
    end:
      steps.length < inspection.journey.steps
        ? steps.reduce((end, event) => Math.max(end, event.end), 0)
        : Date.parse(inspection.visualization.endedAt),
    lanes: JOURNEY_SURFACES.filter((surface) => surfaces.has(surface)),
    groups: inspection.visualization.order.layers.length,
  };
}

// Follow only the selected membership path; a final proof cannot upgrade an
// inferred path. External evidence can terminate a path outside this view.
export function tracePlacement(view: ObservedJourneyView, eventId: string) {
  const links: JourneyVisualLink[] = [];
  const seen = new Set<string>();
  let current = eventId;
  while (
    current !== view.inspection.visualization.anchor.eventId &&
    !seen.has(current)
  ) {
    seen.add(current);
    const via = view.byId.get(current)?.step.context.viaLinkId;
    const link = via == null ? undefined : view.linksById.get(via);
    if (link === undefined) break;
    links.push(link);
    current = link.from === current ? link.to : link.from;
  }
  return {
    links,
    complete: current === view.inspection.visualization.anchor.eventId,
    // The walk reached a step not read yet: not evidence that is missing.
    unread: !view.byId.has(current),
  };
}

// An exact global observation gap before a selected event. Intervals covering
// its start, including events in another lane, rule out a gap.
export function gapBefore(view: ObservedJourneyView, event: ObservedStep) {
  let previousEnd: number | undefined;
  for (const other of view.steps) {
    if (other.start < event.start)
      previousEnd = Math.max(previousEnd ?? other.end, other.end);
  }
  return previousEnd !== undefined && previousEnd < event.start
    ? { start: previousEnd, end: event.start }
    : null;
}

// One sentence of what the journey did, from the steps read: each surface it
// reached, in the order it first reached it.
export function journeyNarrative(view: ObservedJourneyView) {
  const counts = new Map<JourneySurface, number>();
  for (const event of view.steps)
    counts.set(event.step.surface, (counts.get(event.step.surface) ?? 0) + 1);
  return copy.narrative(
    actorName(view.inspection.journey.actor),
    [...counts].map(([surface, count]) => copy.narrativePart(surface, count)),
  );
}
