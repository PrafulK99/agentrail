import type { Journey, Link } from '@agentrail/capture-schema';

import { InconsistentLinkageError } from './output.js';

/**
 * The members of a stored journey placed by proofs alone: those whose path
 * back to the anchor, followed through each member's `via` link, crosses no
 * inferred link. A member's `state` cannot say it: a held or contested
 * member reads `ambiguous` whatever its path. Each answer is remembered, so
 * a journey is walked once however long its paths are.
 */
export function provenMembersOf(
  journey: Pick<Journey, 'events'>,
  links: readonly Pick<Link, 'id' | 'rule' | 'from' | 'to'>[],
): ReadonlySet<string> {
  const linkById = new Map(links.map((link) => [link.id, link]));
  const viaOf = new Map(
    journey.events.map((member) => [member.eventId, member.via]),
  );
  const proven = new Map<string, boolean>();
  for (const { eventId } of journey.events) {
    const walked: string[] = [];
    const onPath = new Set<string>();
    let at = eventId;
    let answer = proven.get(at);
    while (answer === undefined) {
      if (onPath.has(at))
        throw new InconsistentLinkageError(
          'A stored journey places a member by a path that loops.',
        );
      const via = viaOf.get(at);
      if (via === undefined)
        throw new InconsistentLinkageError(
          'A stored journey places a member by a path that leaves it.',
        );
      walked.push(at);
      onPath.add(at);
      if (via === null) {
        answer = true;
        break;
      }
      const link = linkById.get(via);
      if (link === undefined)
        throw new InconsistentLinkageError(
          'A stored journey places a member by a link it does not hold.',
        );
      if (link.rule === 'inferred') {
        answer = false;
        break;
      }
      at = link.from === at ? link.to : link.from;
      answer = proven.get(at);
    }
    for (const member of walked) proven.set(member, answer);
  }
  return new Set(
    journey.events
      .map((member) => member.eventId)
      .filter((member) => proven.get(member) === true),
  );
}
