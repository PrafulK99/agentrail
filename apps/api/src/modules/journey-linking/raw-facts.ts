import {
  isMcpTransportDiagnostic,
  type LinkageEvent,
} from '@agentrail/capture-schema';

/**
 * What a stored journey's row keeps of its raw events, so no reader has to
 * scan them again: whether it is MCP transport diagnostics alone, and when the first of
 * its events was received. Both are read from its members' events as capture
 * stored them, never from what telemetry projection made of them, so a late
 * span or log moves neither.
 */
export interface JourneyRawFacts {
  /**
   * Its entry and every member is an MCP transport diagnostic: the rule the
   * journeys list and summary read as `diagnostic`.
   */
  readonly diagnosticOnly: boolean;
  readonly firstReceivedAt: Date;
}

/** Facts gathered one member at a time, for a journey read a page at a time. */
export interface MemberFacts {
  allDiagnostic: boolean;
  firstReceivedMs: number;
}

export function noMemberFacts(): MemberFacts {
  return { allDiagnostic: true, firstReceivedMs: Infinity };
}

export function addMember(facts: MemberFacts, member: LinkageEvent): void {
  facts.allDiagnostic &&= isMcpTransportDiagnostic(member);
  facts.firstReceivedMs = Math.min(facts.firstReceivedMs, member.observedAt);
}

/**
 * A journey's facts from its entry event and what its members gave; null for
 * a journey that holds no member, which a stored journey never is.
 */
export function rawFactsOf(
  entry: LinkageEvent,
  facts: MemberFacts,
): JourneyRawFacts | null {
  if (facts.firstReceivedMs === Infinity) return null;
  return {
    diagnosticOnly: isMcpTransportDiagnostic(entry) && facts.allDiagnostic,
    firstReceivedAt: new Date(facts.firstReceivedMs),
  };
}
