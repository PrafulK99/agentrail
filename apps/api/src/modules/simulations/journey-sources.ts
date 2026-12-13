import type {
  SimulationJourneySource,
  SimulationJourneyStep,
} from '@agentrail/contracts';
import { withoutQuery } from '@agentrail/contracts/site';

import { comparable, linksOf } from '../../domain/web-address.js';
import { siteOf, type SiteOwners } from './journey-sites.js';
import type { JourneyStep } from './journey-stages.js';

/**
 * Where a page step's address came from, and whose site it is on. Pure: the steps and the prompt in.
 *
 * What the agent had seen is what it received before the call:
 * the prompt, then each output whose row is above the fetch's own. Two calls
 * made in one turn were made before either answered, so neither can have led
 * to the other. The first source in this order wins: the task, a search
 * result, a command's output, a page's link, else typed.
 */

/** A web step's side of the journey: its search, or its page. */
export type JourneyWeb = NonNullable<SimulationJourneyStep['web']>;

/**
 * The web side of each step that is a search or a page: a fetch's address,
 * or the page a browser step reached, or was on (`onPage`); the address
 * without its query, as the network record shows one. Whose site a page is on is read from
 * the run's Brand Vault version (`owners`; null for a run with none).
 */
export function webOf(
  steps: readonly JourneyStep[],
  run: { readonly promptText: string },
  owners: SiteOwners | null,
): ReadonlyMap<JourneyStep, JourneyWeb> {
  const task = linksOf(run.promptText);
  // Read once each: a run fetches a few pages and reads many outputs.
  const received = steps.flatMap((step) =>
    step.output === undefined
      ? []
      : [
          {
            seq: step.output.seq,
            action: step.action,
            // A link on a page may be relative to it; nothing else has a base.
            links: linksOf(
              step.output.text,
              step.action === 'web_fetch' ? step.input : undefined,
            ),
          },
        ],
  );
  const webs = steps.flatMap((step): [JourneyStep, JourneyWeb][] => {
    if (step.action === 'web_search') {
      return [[step, { kind: 'search', query: step.input }]];
    }
    const url =
      step.action === 'web_fetch'
        ? step.input
        : step.action === 'browse'
          ? (step.subject ?? step.onPage ?? null)
          : null;
    if (url === null) return [];
    const address = comparable(url);
    const seen = (links: ReadonlySet<string>) =>
      address !== undefined && links.has(address);
    const before = received.filter(
      (one) => one.seq < step.seq && seen(one.links),
    );
    const found: SimulationJourneySource = seen(task)
      ? 'task'
      : before.some((one) => one.action === 'web_search')
        ? 'search_result'
        : before.some(
              (one) =>
                one.action !== 'web_search' && one.action !== 'web_fetch',
            )
          ? 'command_output'
          : before.some((one) => one.action === 'web_fetch')
            ? 'page_link'
            : 'typed';
    return [
      [
        step,
        {
          kind: 'page',
          // Its query can hold a token minted during the run.
          url: withoutQuery(url),
          found,
          site: siteOf(url, owners),
        },
      ],
    ];
  });
  return new Map(webs);
}

/** The host of an address, lower-cased; undefined when it has none. */
export function hostOf(url: string): string | undefined {
  return /^(?:https?:\/\/)?([^/\s?#:]+)/i.exec(url.trim())?.[1]?.toLowerCase();
}
