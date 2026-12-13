import type {
  InspectedJourneyStep,
  JourneyInspection,
  JourneyOrderEdge,
  JourneyStepPage,
  JourneyVisualAmbiguity,
  JourneyVisualLink,
} from '@agentrail/contracts';

/** A journey as far as its pages have been read. */
export type LoadedJourney = {
  journey: JourneyInspection['journey'];
  behaviour: JourneyInspection['behaviour'];
  steps: InspectedJourneyStep[];
  visualization: JourneyInspection['visualization'] & {
    order: { layers: string[][]; edges: JourneyOrderEdge[] };
    links: JourneyVisualLink[];
    ambiguities: JourneyVisualAmbiguity[];
  };
};

const once = <Item>(items: readonly Item[], key: (item: Item) => string) => [
  ...new Map(items.map((item) => [key(item), item])).values(),
];

// Pages come in order, so what has been read is a whole prefix of the journey.
// A link or edge reaching across two pages arrives with both.
export function loadedJourney(
  inspection: JourneyInspection,
  pages: readonly JourneyStepPage[],
): LoadedJourney {
  const steps = pages.flatMap((page) => page.items);
  const read = new Set(steps.map((step) => step.eventId));
  const layers: string[][] = [];
  for (const step of steps)
    (layers[step.context.layer] ??= []).push(step.eventId);
  return {
    journey: inspection.journey,
    behaviour: inspection.behaviour,
    steps,
    visualization: {
      ...inspection.visualization,
      order: {
        layers,
        edges: once(
          pages
            .flatMap((page) => page.edges)
            .filter((edge) => read.has(edge.from) && read.has(edge.to)),
          (edge) => `${edge.from}:${edge.to}`,
        ),
      },
      links: once(
        pages.flatMap((page) => page.links),
        (link) => link.id,
      ),
      ambiguities: once(
        pages.flatMap((page) => page.ambiguities),
        (item) => item.eventId,
      ),
    },
  };
}
