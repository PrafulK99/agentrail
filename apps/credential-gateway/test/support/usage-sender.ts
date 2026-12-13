import type {
  ProviderRefusalReport,
  UsageReport,
  UsageSender,
} from '../../src/usage/usage-sender.js';

/**
 * A sender that keeps what it is given, in order, instead of sending it.
 * `events` is both kinds in the order they were sent; a refusal is taken at
 * once unless `takeRefusal` says when.
 */
export function recordingUsageSender(
  options: {
    readonly takeRefusal?: (report: ProviderRefusalReport) => Promise<void>;
  } = {},
): {
  readonly sender: UsageSender;
  readonly reports: UsageReport[];
  /** The call id each report was sent with, beside `reports`. */
  readonly callIds: Array<string | undefined>;
  readonly refusals: ProviderRefusalReport[];
  readonly events: Array<
    | { readonly kind: 'usage'; readonly report: UsageReport }
    | { readonly kind: 'refusal'; readonly report: ProviderRefusalReport }
  >;
} {
  const reports: UsageReport[] = [];
  const callIds: Array<string | undefined> = [];
  const refusals: ProviderRefusalReport[] = [];
  const events: Array<
    | { readonly kind: 'usage'; readonly report: UsageReport }
    | { readonly kind: 'refusal'; readonly report: ProviderRefusalReport }
  > = [];
  return {
    sender: {
      send: (report, callId) => {
        reports.push(report);
        callIds.push(callId);
        events.push({ kind: 'usage', report });
      },
      sendRefusal: (report) => {
        refusals.push(report);
        events.push({ kind: 'refusal', report });
        return options.takeRefusal?.(report) ?? Promise.resolve();
      },
      pending: () => 0,
      settled: () => Promise.resolve(),
    },
    reports,
    callIds,
    refusals,
    events,
  };
}
