/**
 * How many calls and events a linking run takes from a workspace's backlog.
 * The configuration reads these for its defaults and bounds, so they live
 * apart from the service and pull nothing else in.
 */

/**
 * The calls a run starts from, in the absence of any reason to take fewer
 * (`JOURNEY_LINKING_MAX_CALLS_PER_RUN`). Each run reopens the journeys
 * within the inferred layer's reach of its new events, so a run that takes
 * fewer seconds of a backlog than that reach reads the same journeys again
 * in the run after it: edge traffic is about one event a call, so calls,
 * not events, were what cut a run short.
 */
export const MAX_CALLS_PER_RUN_DEFAULT = 10_000;

/**
 * New events one run links at most. A backlog, such as one an outage left,
 * is linked this many at a time, each run reopening the journeys the one
 * before it stored, so no run's input grows with how long the backlog is.
 * It leaves most of what a run links (`EVENTS_PER_RUN`) to the open
 * journeys a run links with them.
 */
export const NEW_EVENTS_PER_RUN = 10_000;

/**
 * The new events past which a run takes no further call
 * (`JOURNEY_LINKING_TARGET_EVENTS_PER_RUN`): a stretch stops at the first
 * call that reaches it. By default it is `NEW_EVENTS_PER_RUN`, so no run
 * takes fewer events than before it existed; set lower, a run of heavy
 * calls stops sooner while one of light calls still goes on to the call cap.
 */
export const TARGET_EVENTS_PER_RUN_DEFAULT = NEW_EVENTS_PER_RUN;
