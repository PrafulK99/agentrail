import { withoutQuery } from '@agentrail/contracts/site';

import type { BrowserPage } from './browser-part.js';
import type { JourneyStep } from './journey-stages.js';

/**
 * The journey's browser steps, from the browser's own page log where the
 * attempt kept one. Pure: the steps
 * and the pages in.
 *
 * The agent's stream names the page a browser call ended on, at best. One
 * call can reach several: a script that opens four tabs, each a page the
 * agent read (measured: a Codex run, Agentrail against Amplitude,
 * 2026-11-23, one `browser_run_code` opened three Agentrail pages, which the
 * stream named none of). The page log names every page each tab reached and
 * when, so each page a call reached is a step of that call: its number, its
 * tool, the page's time. A call that reached none is on the page the
 * browser was showing.
 *
 * A page is the call's when the log has it after the call before it was
 * answered and by the time this one was: the two logs are written by
 * different processes, and an agent can write a call only once it has
 * finished (Codex writes `item/started` 14 ms before `item/completed`, after
 * the pages it opened), so the call's own row says nothing of when it began.
 */
export function withBrowserPages(
  steps: readonly JourneyStep[],
  pages: readonly BrowserPage[] | null,
): JourneyStep[] {
  const arrivals = pages?.filter((page) => page.arrived) ?? null;
  const browse = steps.filter((step) => step.action === 'browse');
  const answered = browse.map((step) => Date.parse(step.output?.at ?? step.at));
  let shown: string | undefined;
  let call = -1;
  return steps.flatMap((step, index): JourneyStep[] => {
    if (step.action !== 'browse') return [step];
    call += 1;
    if (arrivals !== null) {
      const after = answered[call - 1] ?? -Infinity;
      const until =
        call === browse.length - 1 ? Infinity : (answered[call] ?? Infinity);
      const reached = distinctPages(
        arrivals.filter((page) => page.atMs > after && page.atMs <= until),
      );
      const last = reached.at(-1);
      if (last !== undefined) {
        // Chrome's error page is no page the browser went on to show.
        if (!isErrorPage(last.url)) shown = last.url;
        // Between the steps around it, so the steps stay in their order.
        const earliest = Date.parse(steps[index - 1]?.at ?? step.at);
        const latest = Date.parse(steps[index + 1]?.at ?? '') || Infinity;
        return reached.map((page, at) => {
          const placed = {
            ...step,
            at: new Date(
              Math.min(Math.max(page.atMs, earliest), latest),
            ).toISOString(),
            subject: page.url,
            // Each its own step at the call's number, told apart by its page.
            input: reached.length === 1 ? step.input : page.url,
            output: at === 0 ? step.output : undefined,
          };
          return isErrorPage(page.url) ? failedLoad(placed, step) : placed;
        });
      }
    }
    if (step.subject !== null) {
      shown = step.subject;
      return [step];
    }
    return [shown === undefined ? step : { ...step, onPage: shown }];
  });
}

/**
 * Chrome's own error page, shown when a navigation failed (no answer, a
 * refused certificate): no page of anyone's, but the call that asked for one
 * failing.
 */
function isErrorPage(url: string): boolean {
  return url.startsWith('chrome-error://');
}

/**
 * A page that did not load: a failed step on the address the call asked
 * for, read from its input (`{"url": …}`); with none, on no page.
 */
function failedLoad(placed: JourneyStep, call: JourneyStep): JourneyStep {
  const asked = askedUrl(call.input);
  return {
    ...placed,
    subject: asked,
    output: {
      seq: call.output?.seq ?? 0,
      at: call.output?.at ?? placed.at,
      text: call.output?.text ?? '',
      failed: true,
    },
  };
}

function askedUrl(input: string): string | null {
  if (!input.trimStart().startsWith('{')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const url = (parsed as Record<string, unknown>)['url'];
  return typeof url === 'string' && URL.canParse(url) ? url : null;
}

/**
 * Each page once, at the first time it was reached, as the journey shows a
 * page: without its query, so two sign-in redirects that differ only in
 * their tokens are one page, and one step.
 */
function distinctPages(pages: readonly BrowserPage[]): BrowserPage[] {
  const seen = new Set<string>();
  return pages.filter((page) => {
    const shown = withoutQuery(page.url);
    if (seen.has(shown)) return false;
    seen.add(shown);
    return true;
  });
}
