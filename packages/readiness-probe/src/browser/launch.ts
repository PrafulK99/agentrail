import type { BrowserType } from 'playwright-core';
import { BrowserUnavailableError } from '../errors.js';

/**
 * playwright-core, loaded only when a page is read in Chrome: it is an
 * optional peer dependency, so a scan that reads over HTTP alone runs without
 * it (or any Chrome) installed.
 */
async function playwright() {
  try {
    return await import('playwright-core');
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ERR_MODULE_NOT_FOUND'
    )
      throw new BrowserUnavailableError(
        'Starting Chrome failed: playwright-core is not installed. Install it to read pages in Chrome.',
        { cause: error },
      );
    throw error;
  }
}

/**
 * One Chrome per scan, with its own sandbox and the WebMCP flag. A caller
 * that holds playwright-core itself passes its `chromium`: a package linked
 * into a workspace resolves its optional peer from its own folder, not the
 * caller's.
 */
export async function launchBrowser(input: {
  executablePath: string;
  timeout: number;
  chromium?: BrowserType;
}) {
  const chromium = input.chromium ?? (await playwright()).chromium;
  return chromium.launch({
    executablePath: input.executablePath,
    chromiumSandbox: true,
    headless: true,
    timeout: input.timeout,
    env: { PATH: '/usr/bin:/bin', HOME: '/tmp', LANG: 'C.UTF-8' },
    ignoreDefaultArgs: [
      '--disable-ipc-flooding-protection',
      '--disable-popup-blocking',
      '--disable-hang-monitor',
      '--enable-unsafe-swiftshader',
      '--unsafely-disable-devtools-self-xss-warnings',
      '--disable-client-side-phishing-detection',
      '--disable-prompt-on-repost',
      // Playwright's default bundle also disables storage/origin protections.
      '--disable-features=AvoidUnnecessaryBeforeUnloadCheckSync,DestroyProfileOnBrowserClose,DialMediaRouteProvider,GlobalMediaControls,HttpsUpgrades,LensOverlay,MediaRouter,PaintHolding,ThirdPartyStoragePartitioning,BlockOriginHeaderModificationOnRedirect,Translate,AutoDeElevate,OptimizationHints,msForceBrowserSignIn,msEdgeUpdateLaunchServicesPreferredVersion',
    ],
    args: [
      '--enable-features=WebMCP,WebMCPTesting',
      '--disable-quic',
      '--disable-webgl',
      // Docker's /dev/shm is 64 MB; Chrome writes its shared memory to /tmp.
      '--disable-dev-shm-usage',
    ],
  });
}
