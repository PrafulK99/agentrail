// Copyright 2025 Kernel, Inc. (kernel/kernel-images at 06f5f9f, server/lib/cdpmonitor/)
// Copyright 2026 AETERNUS INC
//
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. You may obtain a copy
// of the License at http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
// WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the
// License for the specific language governing permissions and limitations
// under the License.
//
// Changed from Kernel's: the events are Kernel's (handlers.go:128-195) and a
// screenshot is taken from the X screen by ffmpeg as Kernel's is
// (screenshot.go:100-125); this is TypeScript over the shared CDP client,
// writes one JSON line per event to a file, takes no rate limit and injects
// no script into the page.

/**
 * The browser's page log (runtime LLD 6.2): connects through the CDP proxy
 * as one more client, attaches to every page, and writes one line per page
 * event to `/browser/pages.jsonl`, with a screenshot of the X screen after
 * each load and each same-document navigation. Its first line on stdout says
 * it is attached; `argus-browser` waits for it. It ends when the browser
 * does, or on SIGTERM once its waiting screenshots are taken.
 */

import { spawn } from 'node:child_process';
import {
  appendFileSync,
  createWriteStream,
  lstatSync,
  mkdirSync,
} from 'node:fs';

import {
  CdpClosedError,
  CdpCommandError,
  connectCdp,
  type CdpEvent,
} from '../base/driver/cdp.ts';

const ENDPOINT = 'http://127.0.0.1:9222';
const PAGES = '/browser/pages.jsonl';
const SCREENSHOTS = '/browser/screenshots';
const RECORDING_ERRORS = '/browser/recording-errors.log';
const DISPLAY = ':99';

/** One line of `pages.jsonl` from one CDP event, or none for the rest. */
export function pageLine(event: CdpEvent): Record<string, unknown> | undefined {
  const params = event.params;
  switch (event.method) {
    case 'Page.frameNavigated': {
      const frame = params.frame as { parentId?: string; url?: string };
      return frame.parentId === undefined ? { url: frame.url } : undefined;
    }
    case 'Page.navigatedWithinDocument':
      return { url: params.url };
    case 'Page.domContentEventFired':
    case 'Page.loadEventFired':
    case 'Inspector.targetCrashed':
      return {};
    case 'Page.javascriptDialogOpening':
      return {
        dialogType: params.type,
        message: params.message,
        url: params.url,
      };
    case 'Page.downloadWillBegin':
      return { url: params.url, suggestedFilename: params.suggestedFilename };
    case 'Runtime.exceptionThrown': {
      const details = params.exceptionDetails as {
        text?: string;
        exception?: { description?: string };
      };
      return { text: details.exception?.description ?? details.text };
    }
    case 'Runtime.consoleAPICalled': {
      if (params.type !== 'error') return undefined;
      const args = params.args as readonly {
        value?: unknown;
        description?: string;
      }[];
      return {
        text: args
          .map(
            (arg) =>
              arg.description ??
              (typeof arg.value === 'string'
                ? arg.value
                : JSON.stringify(arg.value)),
          )
          .join(' '),
      };
    }
    default:
      return undefined;
  }
}

/** Takes a screenshot after these; the line carries its number. */
const SCREENSHOT_AFTER: ReadonlySet<string> = new Set([
  'Page.loadEventFired',
  'Page.navigatedWithinDocument',
]);

async function main(): Promise<void> {
  mkdirSync(SCREENSHOTS, { recursive: true });
  const log = createWriteStream(PAGES, { flags: 'a' });
  let seq = 0;
  let screenshots = 0;
  const write = (fields: Record<string, unknown>): void => {
    seq += 1;
    log.write(
      `${JSON.stringify({ seq, t: new Date().toISOString(), ...fields })}\n`,
    );
  };
  // One capture at a time, in order: a page that changes route quickly asks
  // for them faster than ffmpeg takes them, and they would compete with
  // Chromium and the video. A capture that fails is named in
  // recording-errors.log, which makes the record's browser part incomplete;
  // pages.jsonl still names the screenshot the page asked for.
  let capturing = Promise.resolve();
  // Set once the browser has gone: a capture still waiting would photograph
  // a screen without the page it names, so it is named as not taken.
  let browserGone = false;
  const capture = (n: number): Promise<void> =>
    new Promise((done) => {
      const file = `${SCREENSHOTS}/${String(n)}.png`;
      const started = Date.now();
      if (browserGone) {
        appendFileSync(
          RECORDING_ERRORS,
          `screenshot ${String(n)}: the browser had closed before it was taken\n`,
        );
        done();
        return;
      }
      // From the X screen, not Page.captureScreenshot: nothing is sent into
      // the agent's tab.
      const ffmpeg = spawn(
        'ffmpeg',
        [
          '-loglevel',
          'error',
          '-f',
          'x11grab',
          '-i',
          DISPLAY,
          '-vframes',
          '1',
          file,
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let said = '';
      ffmpeg.stderr.on('data', (chunk: Buffer) => {
        said += chunk.toString('utf8');
      });
      const failed = (why: string): void => {
        appendFileSync(
          RECORDING_ERRORS,
          `screenshot ${String(n)}: ${why}${said === '' ? '' : `: ${said.trim()}`}\n`,
        );
        done();
      };
      ffmpeg.on('error', (error) => {
        failed(`ffmpeg could not be started: ${error.message}`);
      });
      ffmpeg.on('close', (code) => {
        if (code !== 0) {
          failed(`ffmpeg exited ${String(code)}`);
          return;
        }
        // ffmpeg exits 0 also when it did not write the file (measured: a
        // file already at that name is left as it was), so the image is
        // looked at: a regular file, not empty, written by this capture.
        const written = lstatSync(file, { throwIfNoEntry: false });
        if (
          written === undefined ||
          !written.isFile() ||
          written.size === 0 ||
          written.mtimeMs < started - 1_000
        ) {
          failed('no image was written');
          return;
        }
        done();
      });
    });
  const screenshot = (): number => {
    screenshots += 1;
    const n = screenshots;
    capturing = capturing.then(() => capture(n));
    return n;
  };

  const cdp = await connectCdp(ENDPOINT);
  const pages = new Map<string, string>();
  // A stop (SIGTERM from argus-browser) ends the page log there and lets the
  // waiting captures finish while Chromium still shows the pages they name;
  // argus-browser closes Chromium only after this process has exited.
  let stopping = false;
  const stopped = new Promise<void>((done) => {
    process.once('SIGTERM', () => {
      stopping = true;
      done();
    });
  });

  cdp.onEvent((event) => {
    if (stopping) return;
    if (event.method === 'Target.attachedToTarget') {
      const info = event.params.targetInfo as {
        targetId: string;
        type: string;
        url: string;
      };
      const sessionId = event.params.sessionId as string;
      if (info.type !== 'page') return;
      pages.set(sessionId, info.targetId);
      write({ targetId: info.targetId, event: event.method, url: info.url });
      void Promise.all([
        cdp.send('Page.enable', {}, sessionId),
        cdp.send('Runtime.enable', {}, sessionId),
        cdp.send('Inspector.enable', {}, sessionId),
      ]).catch((error: unknown) => {
        // A tab closed while it was being attached: its detach line follows.
        if (
          error instanceof CdpCommandError ||
          error instanceof CdpClosedError
        ) {
          process.stderr.write(
            `attaching to ${info.targetId}: ${error.message}\n`,
          );
          return;
        }
        throw error;
      });
      return;
    }
    if (event.method === 'Target.detachedFromTarget') {
      const sessionId = event.params.sessionId as string;
      const targetId = pages.get(sessionId);
      if (targetId === undefined) return;
      pages.delete(sessionId);
      write({ targetId, event: event.method });
      return;
    }
    if (event.sessionId === undefined) return;
    const targetId = pages.get(event.sessionId);
    if (targetId === undefined) return;
    const fields = pageLine(event);
    if (fields === undefined) return;
    write({
      targetId,
      event: event.method,
      ...fields,
      ...(SCREENSHOT_AFTER.has(event.method)
        ? { screenshot: screenshot() }
        : {}),
    });
  });

  await cdp.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  process.stdout.write(`${JSON.stringify({ type: 'attached' })}\n`);

  // Ends when the browser does, or on a stop: `argus-browser` sends SIGTERM
  // first, so the captures still waiting are taken while Chromium shows the
  // pages they name, and only then closes Chromium. A browser that went away
  // by itself leaves its waiting captures named as not taken.
  void cdp.closed.then(() => {
    browserGone = true;
  });
  await Promise.race([cdp.closed, stopped]);
  // No event is read once stopping, so nothing joins the queue after this.
  await capturing;
  await new Promise<void>((done) => log.end(done));
  cdp.close();
}

if (import.meta.main) {
  await main();
}
