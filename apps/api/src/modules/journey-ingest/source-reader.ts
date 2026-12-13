import type {
  JourneySource,
  JourneySourceListResponse,
} from '@agentrail/contracts';

// Older web bundles parse a source with a strict schema that has no
// `payloadCapture`: an open tab of an earlier build would refuse the answer
// to creating one, and never show its secret. A reader opts in to it.
function withoutPayloadCapture<T extends JourneySource>(source: T): T {
  const original = { ...source };
  delete original.payloadCapture;
  return original;
}

export function sourceForReader<T extends JourneySource>(
  value: T,
  payloadCapture: boolean,
): T {
  return payloadCapture ? value : withoutPayloadCapture(value);
}

export function sourcesForReader(
  value: JourneySourceListResponse,
  payloadCapture: boolean,
): JourneySourceListResponse {
  return payloadCapture
    ? value
    : { ...value, items: value.items.map(withoutPayloadCapture) };
}
