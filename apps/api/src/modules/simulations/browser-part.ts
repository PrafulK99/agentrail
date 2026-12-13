import { jsonLines } from '@agentrail/contracts/json-lines';

/**
 * The browser's part of an attempt's record, read for watching it back
 * (the journey's Browser card): the pages it showed and the clicks and
 * typing it was sent. Each log is read a line at a time from storage and
 * only the fields the screen shows are kept, so a long page or command log
 * is never held whole; the screenshots and the video are never read here.
 */

/**
 * When the video started, from `browser/video-started.txt` as the browser
 * image writes it (`date -u +%Y-%m-%dT%H:%M:%S.%3NZ`, then a newline), in
 * milliseconds. Anything else in the file is damage: `Date.parse` alone
 * would read loose text (`Sun Nov  8 22:40:05 UTC`) as some other date and
 * put the video years out of step.
 */
export function videoStartOf(text: string): number {
  const written = text.trim();
  if (!VIDEO_STARTED.test(written))
    throw new BrowserLogDamagedError('video-started.txt', 1);
  return Date.parse(written);
}

const VIDEO_STARTED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u;

/** A page the browser showed, at the time its log says, in milliseconds. */
export interface BrowserPage {
  readonly atMs: number;
  readonly url: string;
  /** Its screenshot's number (`screenshots/<n>.png`); null for one with none. */
  readonly screenshot: number | null;
  /**
   * Its tab moved to this page here: the tab's first page, or another than
   * the one it showed. A later screenshot of the page a tab is still on
   * (the page drew more after it loaded) is not an arrival.
   */
  readonly arrived: boolean;
}

export type BrowserInput =
  | {
      readonly atMs: number;
      readonly kind: 'click';
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly atMs: number;
      readonly kind: 'type';
      readonly characters: number;
    };

/**
 * A line of the browser's own logs that is not a record, other than a last
 * line cut short (a container stopped mid-write can leave one). The runner
 * writes these logs, so one is damage, and the browser part says so rather
 * than showing what is left as if it were whole.
 */
export class BrowserLogDamagedError extends Error {
  override readonly name = 'BrowserLogDamagedError';

  constructor(file: string, line: number) {
    super(`browser/${file} line ${String(line)} is not a JSON record.`);
  }
}

/**
 * Each record of a JSON-lines file, read a line at a time. `wanted` is
 * asked of the raw line first, so a line the reader does not need is never
 * parsed. A last line that does not parse is a write cut short and is
 * skipped; any other throws `BrowserLogDamagedError`.
 */
async function* recordsOf(
  body: AsyncIterable<Uint8Array>,
  file: string,
  wanted: (line: string) => boolean,
): AsyncGenerator<Record<string, unknown>> {
  const lines = jsonLines(body);
  let number = 0;
  let cutShort: number | undefined;
  for await (const line of lines) {
    number += 1;
    if (cutShort !== undefined)
      throw new BrowserLogDamagedError(file, cutShort);
    if (line.trim() === '' || !wanted(line)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      cutShort = number;
      continue;
    }
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
      yield parsed as Record<string, unknown>;
  }
}

function timeOf(record: Record<string, unknown>): number | undefined {
  const t = record['t'];
  if (typeof t !== 'string') return undefined;
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * The pages `browser/pages.jsonl` says the browser showed, in order. A line
 * with an address moves its tab to that page; a line with a screenshot is
 * that tab's page at that moment. A page is listed once per screenshot, and
 * once with no screenshot when the browser left it before one was taken;
 * a navigation and the screenshot of the same page after it are one entry
 * at the navigation's time. Each tab is followed on its own: one call can
 * open several tabs at once, whose lines interleave (measured: a Codex run,
 * 2026-11-23, four tabs opened within 0.2 s). `about:blank`, the empty tab,
 * is no page.
 */
export async function readBrowserPages(
  body: AsyncIterable<Uint8Array>,
): Promise<BrowserPage[]> {
  type Entry = {
    atMs: number;
    url: string;
    screenshot: number | null;
    arrived: boolean;
  };
  const pages: Entry[] = [];
  // Each tab's page, and the last entry listed for it.
  const tabs = new Map<string, { url: string; last: Entry | undefined }>();
  for await (const record of recordsOf(body, 'pages.jsonl', () => true)) {
    const atMs = timeOf(record);
    const target = record['targetId'];
    const address = record['url'];
    const shot = record['screenshot'];
    if (atMs === undefined || typeof target !== 'string') continue;
    let tab = tabs.get(target);
    if (typeof address === 'string') {
      tab = { url: address, last: tab?.last };
      tabs.set(target, tab);
    }
    const screenshot =
      typeof shot === 'number' && Number.isInteger(shot) ? shot : null;
    if (typeof address !== 'string' && screenshot === null) continue;
    if (tab === undefined || tab.url === 'about:blank') continue;
    const { url, last } = tab;
    if (last?.url === url && last.screenshot === null) {
      if (screenshot !== null) last.screenshot = screenshot;
      continue;
    }
    if (screenshot === null && last?.url === url) continue;
    const entry = { atMs, url, screenshot, arrived: last?.url !== url };
    pages.push(entry);
    tab.last = entry;
  }
  return pages;
}

/**
 * The clicks and typing `browser/cdp-commands.jsonl` says the browser was
 * sent: a mouse press, where it pressed, and an `Input.insertText`, by the
 * length the log keeps. Every other command (a mouse move, a release, a
 * scroll) is skipped before it is parsed.
 */
export async function readBrowserInputs(
  body: AsyncIterable<Uint8Array>,
): Promise<BrowserInput[]> {
  const inputs: BrowserInput[] = [];
  const wanted = (line: string) =>
    line.includes('"mousePressed"') || line.includes('"Input.insertText"');
  for await (const record of recordsOf(body, 'cdp-commands.jsonl', wanted)) {
    const atMs = timeOf(record);
    const params = record['params'];
    if (atMs === undefined || typeof params !== 'object' || params === null)
      continue;
    const given = params as Record<string, unknown>;
    if (
      record['method'] === 'Input.dispatchMouseEvent' &&
      given['type'] === 'mousePressed' &&
      typeof given['x'] === 'number' &&
      typeof given['y'] === 'number'
    ) {
      inputs.push({ atMs, kind: 'click', x: given['x'], y: given['y'] });
    } else if (
      record['method'] === 'Input.insertText' &&
      typeof given['textLength'] === 'number'
    ) {
      inputs.push({ atMs, kind: 'type', characters: given['textLength'] });
    }
  }
  return inputs;
}
