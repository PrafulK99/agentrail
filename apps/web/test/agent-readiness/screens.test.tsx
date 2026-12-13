// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react';
import { afterEach, beforeEach, expect, it, vi, describe } from 'vitest';
import type {
  AgentReadinessScanView,
  AgentReadinessScanDetail,
  AgentReadinessResourceMap,
  AgentReadinessSettings,
} from '@agentrail/contracts';
import { AgentReadinessScreen } from '../../features/agent-readiness/screen';
import {
  FAILED,
  FINISHED,
  OLDER,
  RUNNING,
  detail,
  scan,
  settings,
  check,
  SUMMARY,
} from './support';
import { prepareDom, render, settle, button, click } from '../support/render';
import { ScanScreen } from '../../features/agent-readiness/scan-screen';
import { ResourceMapScreen } from '../../features/agent-readiness/resource-map-screen';
import { focusManager } from '@tanstack/react-query';
import { toast } from '@agentrail/ui/components/sonner';
import { TopBarActionsContext } from '../../components/layout/top-bar-actions';
import { ReadinessSettingsScreen } from '../../features/agent-readiness/settings-screen';

// Each describe below answers reads with its own fake API and picks the
// viewer's role; the mocks read whichever is current.
const mocked = vi.hoisted((): { role: 'admin' | 'member'; api: unknown } => ({
  role: 'member',
  api: undefined,
}));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace' },
    role: mocked.role,
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => mocked.api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/ui/components/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('../../lib/save-file', () => ({ saveFile: vi.fn() }));
// The query string follows history.replaceState, as Next's does.
vi.mock('next/navigation', () => ({
  usePathname: () => '/agent-readiness/scans/scan',
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () =>
    new URLSearchParams(
      useSyncExternalStore(
        (changed) => {
          window.addEventListener('replacestate', changed);
          return () => window.removeEventListener('replacestate', changed);
        },
        () => window.location.search,
      ),
    ),
}));

describe('readiness overview', () => {
  // The history each round of list reads answers with, in turn; the last
  // repeats. The overview reads the newest scans and the history its own page,
  // so each page size counts its own reads.
  let histories: AgentReadinessScanView[][] = [];
  let listReads = new Map<string, number>();
  // What the latest scan's detail read answers with.
  let latest: AgentReadinessScanDetail = detail;
  let started = 0;

  function api(path: string, _schema: unknown, options?: { method?: string }) {
    if (path.endsWith('/settings')) return Promise.resolve(settings);
    if (path.endsWith('/scans') && options?.method === 'POST') {
      started += 1;
      return Promise.resolve(
        scan(RUNNING, {
          state: 'running',
          ending: null,
          score: null,
          grade: null,
        }),
      );
    }
    if (path.includes('/scans?')) {
      const query = new URL(path, 'https://api.example.com').searchParams;
      const pageSize = query.get('pageSize') ?? '';
      const round = listReads.get(pageSize) ?? 0;
      listReads.set(pageSize, round + 1);
      const items = histories[Math.min(round, histories.length - 1)] ?? [];
      return Promise.resolve({
        items,
        total: items.length,
        page: Number(query.get('page')),
        pageSize: Number(pageSize),
      });
    }
    if (path.includes('/scans/')) return Promise.resolve(latest);
    return Promise.reject(new Error(`unexpected ${path}`));
  }

  let page: Awaited<ReturnType<typeof render>> | undefined;
  let topBar: HTMLElement;

  // The overview with the shell's top bar, where its actions go.
  async function show() {
    topBar = document.createElement('div');
    document.body.append(topBar);
    const shown = await render(
      <TopBarActionsContext value={topBar}>
        <AgentReadinessScreen />
      </TopBarActionsContext>,
    );
    await settle();
    return shown;
  }

  beforeEach(() => {
    mocked.api = api;
    mocked.role = 'member';
    prepareDom();
    listReads = new Map();
    latest = detail;
    started = 0;
    vi.mocked(toast.success).mockClear();
  });

  afterEach(() => {
    page?.unmount();
    page = undefined;
    topBar.remove();
    vi.useRealTimers();
  });

  it('keeps the last finished score on screen under a newer failed scan, and names its cause', async () => {
    histories = [
      [
        scan(FAILED, {
          ending: 'failed',
          endingCause: 'the collector image could not be pulled',
          score: null,
          grade: null,
          coverage: null,
          createdAt: '2026-10-05T09:00:00.000Z',
        }),
        scan(FINISHED, { score: 81 }),
      ],
    ];
    page = await show();
    expect(page.container.textContent).toContain('81');
    expect(page.container.textContent).toContain(
      'The scan couldn’t finish because the collector image could not be pulled. Your last score (81) is still shown.',
    );
  });

  it('reads the history again every five seconds while a scan is active, and stops once it has ended', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    histories = [
      [
        scan(RUNNING, {
          state: 'running',
          ending: null,
          score: null,
          grade: null,
        }),
      ],
      [scan(RUNNING, { score: 70 })],
    ];
    page = await show();
    // The newest 50 for the score and status, and the history's first page.
    expect(Object.fromEntries(listReads)).toEqual({ '50': 1, '5': 1 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(Object.fromEntries(listReads)).toEqual({ '50': 2, '5': 2 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(Object.fromEntries(listReads)).toEqual({ '50': 2, '5': 2 });
  });

  // Fails if someone lists only the first fix again, drops the dotted motif
  // or total gain header, or stops linking a fix to its check on the scan page.
  it('lists every check whose fix adds points under Fix next, largest first, each opening its check', async () => {
    histories = [[scan(FINISHED)]];
    page = await show();
    expect(
      page.container
        .querySelector('[data-slot="fix-next-dots"]')
        ?.getAttribute('aria-hidden'),
    ).toBe('true');
    expect(
      page.container.querySelector('[data-slot="fix-next-total"]')?.textContent,
    ).toContain('+4');
    const fixes = [...page.container.querySelectorAll('ol li a')].map(
      (link) => [link.textContent, link.getAttribute('href')],
    );
    expect(fixes).toEqual([
      [
        'llms.txt formatting',
        `/agent-readiness/scans/${FINISHED}?check=llms-txt-formatting`,
      ],
      [
        'llms.txt links',
        `/agent-readiness/scans/${FINISHED}?check=llms-txt-links`,
      ],
    ]);
  });

  // Fails if Fix next sums independent check gains past the remaining points to
  // 100 (or past a layer's remaining headroom).
  it('caps combined Fix next gain to remaining score headroom', async () => {
    const result = detail.result;
    if (!result) throw new Error('the fixture has no result');
    latest = {
      scan: scan(FINISHED, { score: 94, grade: 'A' }),
      result: {
        ...result,
        score: 94,
        grade: 'A',
        layers: [
          { id: 'discovery', weight: 20, score: 18, earned: 18, possible: 20 },
          { id: 'access', weight: 30, score: 25, earned: 25, possible: 30 },
          { id: 'usability', weight: 40, score: 40, earned: 40, possible: 40 },
          { id: 'payments', weight: 10, score: null, earned: 0, possible: 0 },
        ],
        checks: [
          check('fix-a', 'Discovery fix', 'failed', 'Missing.', {
            layer: 'discovery',
            fixGain: 2,
          }),
          check('fix-b', 'Access fix', 'failed', 'Missing.', {
            layer: 'access',
            fixGain: 5,
          }),
        ],
      },
    };
    histories = [[scan(FINISHED, { score: 94, grade: 'A' })]];
    page = await show();
    const total = page.container.querySelector('[data-slot="fix-next-total"]');
    expect(total?.textContent).toContain('+6');
    expect(total?.textContent).not.toContain('+7');
  });

  // Fails if the "A grade · 90" threshold label collides with the first score
  // label on the Figma [78, 78, 96, 89] series.
  it('keeps the A grade · 90 threshold label clear of the first score label on [78, 78, 96, 89]', async () => {
    histories = [
      [
        scan(FINISHED, {
          score: 89,
          grade: 'B',
          createdAt: '2026-11-24T09:00:00.000Z',
        }),
        scan('44444444-4444-4444-8444-444444444443', {
          score: 96,
          grade: 'A+',
          createdAt: '2026-11-17T09:00:00.000Z',
        }),
        scan('44444444-4444-4444-8444-444444444442', {
          score: 78,
          grade: 'B',
          createdAt: '2026-11-15T09:00:00.000Z',
        }),
        scan(OLDER, {
          score: 78,
          grade: 'B',
          createdAt: '2026-11-11T09:00:00.000Z',
        }),
      ],
    ];
    page = await show();
    const trend = page.container.querySelector(
      'section[aria-labelledby="readiness-trend-title"]',
    );
    const threshold = trend?.querySelector('[data-slot="a-grade-label"]');
    const firstScore = trend?.querySelector('[data-slot="score-label"]');
    expect(threshold?.textContent).toBe('A grade · 90');
    expect(firstScore?.textContent).toBe('78');
    const thresholdX = Number(threshold?.getAttribute('x'));
    const thresholdY = Number(threshold?.getAttribute('y'));
    const firstScoreX = Number(firstScore?.getAttribute('x'));
    const firstScoreY = Number(firstScore?.getAttribute('y'));
    const horizontallyClose = Math.abs(thresholdX - firstScoreX) < 72;
    if (horizontallyClose) {
      expect(Math.abs(thresholdY - firstScoreY)).toBeGreaterThanOrEqual(13);
    }
  });

  // Fails if someone draws the A line at another score than the one an A
  // grade starts at (90 since the grade change), or reverts the smooth area
  // curve and hollow markers back to a jagged polyline.
  it('marks where an A grade starts on Score over time with a curved area chart', async () => {
    histories = [
      [
        scan(FINISHED, { score: 72, createdAt: '2026-10-09T09:00:00.000Z' }),
        scan(OLDER, { score: 64 }),
      ],
    ];
    page = await show();
    const trend = page.container.querySelector(
      'section[aria-labelledby="readiness-trend-title"]',
    );
    expect(
      trend?.querySelector('[data-slot="score-curve"]')?.getAttribute('d'),
    ).toContain('C ');
    expect(trend?.querySelector('[data-slot="score-area"]')).not.toBeNull();
    expect(trend?.querySelector('circle')?.getAttribute('fill')).toBe(
      'var(--color-bg-canvas)',
    );
    const labels = [...(trend?.querySelectorAll('text') ?? [])].map(
      (text) => text.textContent,
    );
    expect(labels).toContain('A grade · 90');
    expect(labels).toEqual(expect.arrayContaining(['64', '72']));
  });

  // Fails if someone measures coverage against the pages read rather than
  // the pages found, shows Cut short for a scan that read everything, or drops
  // the proportional dot-matrix waffle graphic.
  it.each([
    {
      coverage: 'budget_ran_out',
      headline: '75% of 4 pages read',
      cells: ['Read2', 'Read with JavaScript1', 'Cut short1'],
      hasCutShortDots: true,
    },
    {
      coverage: 'done',
      headline: '3 pages read',
      cells: ['Read2', 'Read with JavaScript1'],
      hasCutShortDots: false,
    },
  ] as const)(
    'reads coverage against the pages found when the scan is $coverage',
    async ({ coverage, headline, cells, hasCutShortDots }) => {
      const result = detail.result;
      if (!result) throw new Error('the fixture has no result');
      latest = {
        scan: scan(FINISHED, { coverage }),
        result: {
          ...result,
          pageCoverage: {
            captured: 3,
            found: 4,
            complete: 3,
            incomplete: 0,
            rendered: 1,
          },
        },
      };
      histories = [[scan(FINISHED, { coverage })]];
      page = await show();
      const card = page.container.querySelector(
        'section[aria-labelledby="readiness-coverage-title"]',
      );
      expect(card?.textContent).toContain(headline);
      const waffle = card?.querySelector('[data-slot="coverage-waffle"]');
      expect(waffle?.querySelectorAll('circle').length).toBe(256);
      expect(
        waffle?.querySelectorAll('circle[data-category="read"]').length,
      ).toBeGreaterThan(0);
      expect(
        waffle?.querySelectorAll('circle[data-category="rendered"]').length,
      ).toBeGreaterThan(0);
      expect(
        (waffle?.querySelectorAll('circle[data-category="cut_short"]').length ??
          0) > 0,
      ).toBe(hasCutShortDots);
      expect(
        [...(card?.querySelectorAll('dl > div') ?? [])].map(
          (cell) => cell.textContent,
        ),
      ).toEqual(cells);
    },
  );

  // Fails if someone brings back the History header checkbox or a Delete
  // scan control, or stops opening the comparison with the older scan first.
  it('ticks two finished scans to compare, older first, with no header checkbox, no Delete and no pager on one page', async () => {
    histories = [
      [
        scan(FINISHED, { createdAt: '2026-10-09T09:00:00.000Z' }),
        scan(OLDER, { score: 64 }),
      ],
    ];
    page = await show();
    const history = page.container.querySelector('table');
    if (!history) throw new Error('no history');
    expect(history.querySelectorAll('thead [role="checkbox"]')).toHaveLength(0);
    for (const box of history.querySelectorAll('tbody [role="checkbox"]')) {
      if (box instanceof HTMLElement) await click(box);
    }
    expect(page.container.textContent).toContain('2 scans selected');
    expect(button(page.container, 'Compare').getAttribute('href')).toBe(
      `/agent-readiness/compare?from=${OLDER}&to=${FINISHED}`,
    );
    expect(page.container.textContent).not.toContain('Delete');
    expect(
      page.container.querySelector('[data-slot="table-pagination"]'),
    ).toBeNull();
  });

  // Fails if someone drops Scan now from the top bar or its toast, or lets
  // Members miss the way to the settings.
  it('starts a scan from the top bar, says so, and links the settings for a Member', async () => {
    histories = [[scan(FINISHED)]];
    page = await show();
    expect(button(topBar, 'Settings').getAttribute('href')).toBe(
      '/agent-readiness/settings',
    );
    await click(button(topBar, 'Scan now'));
    await settle();
    expect(started).toBe(1);
    expect(toast.success).toHaveBeenCalledWith('The scan is running.');
  });
});

describe('one scan', () => {
  let shown: AgentReadinessScanDetail = detail;
  // The finding ids each fix-prompt or skill request carried.
  const sent: { route: string; findingIds: unknown }[] = [];
  const writeText = vi.fn(() => Promise.resolve());

  function api(path: string, _schema: unknown, options?: { body?: unknown }) {
    if (path.endsWith('/fix-prompt') || path.endsWith('/skill')) {
      sent.push({
        route: path.slice(path.lastIndexOf('/') + 1),
        findingIds: (options?.body as { findingIds: unknown }).findingIds,
      });
      return Promise.resolve(
        path.endsWith('/skill') ? new Blob(['PK']) : { prompt: 'fix these' },
      );
    }
    if (path.includes('/scans/')) return Promise.resolve(shown);
    // The newest scans, for how the score moved: none here.
    if (path.includes('/scans?'))
      return Promise.resolve({ items: [], total: 0, page: 1, pageSize: 50 });
    return Promise.reject(new Error(`unexpected ${path}`));
  }

  const replaceState = window.history.replaceState.bind(window.history);
  let page: Awaited<ReturnType<typeof render>> | undefined;

  beforeEach(() => {
    mocked.api = api;
    prepareDom();
    sent.length = 0;
    shown = detail;
    mocked.role = 'member';
    replaceState(null, '', '/');
    window.history.replaceState = (...args) => {
      replaceState(...args);
      window.dispatchEvent(new Event('replacestate'));
    };
    writeText.mockClear();
    Object.assign(navigator, { clipboard: { writeText } });
  });

  afterEach(() => {
    page?.unmount();
    page = undefined;
    window.history.replaceState = replaceState;
  });

  // The checks list's option that names `name`.
  function option(container: HTMLElement, name: string) {
    const found = [...container.querySelectorAll('[role="option"]')].find(
      (one) => one.textContent.includes(name),
    );
    if (!(found instanceof HTMLElement)) throw new Error(`no check ${name}`);
    return found;
  }

  // The list's section headed `title`, with what it lists.
  function section(container: HTMLElement, title: string) {
    return [...container.querySelectorAll('[role="group"]')].find((group) =>
      container
        .querySelector(`[id="${group.getAttribute('aria-labelledby') ?? ''}"]`)
        ?.textContent.startsWith(title),
    )?.textContent;
  }

  // The name of the check open beside the list.
  function openCheck(container: HTMLElement) {
    return container.querySelector('section[aria-label="Checks"] h2')
      ?.textContent;
  }

  function findingCheckbox(container: HTMLElement, url: string) {
    const row = [...container.querySelectorAll('tbody tr')].find((one) =>
      one.textContent.includes(url),
    );
    const box = row?.querySelector('button[role="checkbox"]');
    if (!(box instanceof HTMLElement)) throw new Error(`no finding for ${url}`);
    return box;
  }

  it('sends exactly the selected findings, kept across a change of check and of filter, to the fix prompt and the skill', async () => {
    replaceState(null, '', '/?check=foundation.llms');
    page = await render(<ScanScreen scanId={FINISHED} />);
    await settle();
    // A family's findings open on the failed ones.
    await click(findingCheckbox(page.container, 'https://acme.test/0'));
    await click(option(page.container, 'Agents can get in'));
    await click(button(page.container, 'All'));
    await click(findingCheckbox(page.container, 'https://acme.test/1'));
    const bar = page.container.querySelector(
      '[role="region"][aria-label="Selected findings"]',
    );
    if (!(bar instanceof HTMLElement)) throw new Error('no selection bar');
    await click(button(bar, 'Copy fix prompt'));
    await click(button(bar, 'Download skill'));
    await settle();
    const ids = [`${FINISHED}:0`, `${FINISHED}:1`];
    expect(sent).toEqual([
      { route: 'fix-prompt', findingIds: ids },
      { route: 'skill', findingIds: ids },
    ]);
    expect(writeText).toHaveBeenCalledWith('fix these');
  });

  // Fails if someone shows the per-check Copy fix prompt on a check with no
  // findings, where there is nothing to send, or sends only some of a
  // check's findings.
  it.each([
    { check: 'llms-txt-formatting', offered: false, sends: [] },
    {
      check: 'foundation.llms',
      offered: true,
      sends: [`${FINISHED}:0`, `${FINISHED}:2`],
    },
  ])(
    'offers Copy fix prompt on $check: $offered',
    async ({ check: checkId, offered, sends }) => {
      replaceState(null, '', `/?check=${checkId}`);
      page = await render(<ScanScreen scanId={FINISHED} />);
      await settle();
      const pane = page.container.querySelector('section[aria-label="Checks"]');
      if (!(pane instanceof HTMLElement)) throw new Error('no checks');
      const copies = [...pane.querySelectorAll('button')].filter(
        (one) => one.textContent.trim() === 'Copy fix prompt',
      );
      expect(copies.length > 0).toBe(offered);
      const [copyButton] = copies;
      if (copyButton) {
        await click(copyButton);
        await settle();
      }
      expect(sent).toEqual(
        offered ? [{ route: 'fix-prompt', findingIds: sends }] : [],
      );
    },
  );

  // Fails if someone drops Delete scan's removal: no scan can be deleted.
  it('offers an Admin no way to delete a scan', async () => {
    mocked.role = 'admin';
    page = await render(<ScanScreen scanId={FINISHED} />);
    await settle();
    expect(page.container.textContent).not.toContain('Delete');
  });

  it("lists the checks left out of the score as not applicable and couldn't check, apart, each with its reason", async () => {
    const shownPage = await render(<ScanScreen scanId={FINISHED} />);
    page = shownPage;
    await settle();
    const notApplicable = section(
      shownPage.container,
      'Left out: not applicable',
    );
    expect(notApplicable).toContain('OpenAPI spec published');
    expect(notApplicable).toContain('No API to check.');
    expect(notApplicable).not.toContain('Agent auth discovery metadata');
    expect(section(shownPage.container, 'Left out: couldn’t check')).toContain(
      'Agent auth discovery metadata',
    );
  });

  // Fails if someone lists every couldn't-check as left out: under the scoring
  // method's current rules a read the site should have answered that failed
  // counts, earning none of its points, so fixing it raises the score.
  it("lists a couldn't-check that counted under Can raise the score, with its points", async () => {
    const result = detail.result;
    if (!result) throw new Error('the fixture has no result');
    shown = {
      ...detail,
      result: {
        ...result,
        checks: [
          ...result.checks,
          check(
            'llms-txt-links-resolve',
            'llms.txt links resolve',
            'couldnt_check',
            'What this check reads could not be read.',
            { fixGain: 2 },
          ),
        ],
      },
    };
    const shownPage = await render(<ScanScreen scanId={FINISHED} />);
    page = shownPage;
    await settle();
    expect(section(shownPage.container, 'Can raise the score')).toContain(
      'llms.txt links resolve',
    );
    expect(
      section(shownPage.container, 'Left out: couldn’t check'),
    ).not.toContain('llms.txt links resolve');
  });

  // Fails if someone groups checks by their result alone: an emerging check
  // that failed never counts, so fixing it cannot raise the score.
  it('lists an emerging check that failed under Not counted yet, not Can raise the score', async () => {
    const result = detail.result;
    if (!result) throw new Error('the fixture has no result');
    shown = {
      ...detail,
      result: {
        ...result,
        checks: [
          ...result.checks,
          check('a2a-agent-card', 'A2A agent card', 'failed', 'No card.', {
            tier: 'emerging',
            label: 'emerging',
            fixGain: null,
          }),
        ],
      },
    };
    const shownPage = await render(<ScanScreen scanId={FINISHED} />);
    page = shownPage;
    await settle();
    expect(section(shownPage.container, 'Not counted yet')).toContain(
      'A2A agent card',
    );
    expect(section(shownPage.container, 'Can raise the score')).not.toContain(
      'A2A agent card',
    );
  });

  // Fails if someone stops reading the check from the URL, so a link to a
  // check opens another, or opens on the engine's first check instead of the
  // one whose fix adds the most: here the engine lists the +1 warning first.
  it.each([
    { query: '', opens: 'llms.txt formatting' },
    { query: '?check=llms-txt-links', opens: 'llms.txt links' },
    { query: '?check=no-such-check', opens: 'llms.txt formatting' },
  ])('opens the scan with $query on $opens', async ({ query, opens }) => {
    const result = detail.result;
    if (!result) throw new Error('the fixture has no result');
    shown = {
      ...detail,
      result: { ...result, checks: result.checks.toReversed() },
    };
    replaceState(null, '', `/${query}`);
    page = await render(<ScanScreen scanId={FINISHED} />);
    await settle();
    expect(openCheck(page.container)).toBe(opens);
  });

  // Fails if someone drops the list's keys, or orders them other than the
  // list: the next check after the last that can raise the score is the first
  // left out.
  it('moves to the next check listed with the down arrow', async () => {
    replaceState(null, '', '/?check=llms-txt-links');
    page = await render(<ScanScreen scanId={FINISHED} />);
    await settle();
    const list = page.container.querySelector('[role="listbox"]');
    if (!(list instanceof HTMLElement)) throw new Error('no list of checks');
    await act(async () => {
      list.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
      await Promise.resolve();
    });
    await settle();
    expect(openCheck(page.container)).toBe('OpenAPI spec published');
    expect(new URLSearchParams(window.location.search).get('check')).toBe(
      'openapi-spec',
    );
  });

  // Fails if someone shows the score without its grade or its one-line
  // summary, or drops a layer that had nothing to count instead of showing it
  // N/A.
  it('shows the score with its grade, its summary and every layer on its weight, N/A included', async () => {
    const shownPage = await render(<ScanScreen scanId={FINISHED} />);
    page = shownPage;
    await settle();
    const text = shownPage.container.textContent;
    expect(text).toContain('B');
    expect(text).toContain('Competitive');
    expect(text).toContain(SUMMARY);
    expect(text).toContain('19 / 20');
    expect(text).toContain('Payments');
    expect(text).toContain('N/A');
  });

  // Fails if someone shows the points a fix would add only for a failed check:
  // a warning earned part of its points and fixing it adds the rest.
  it('shows a warning check with the points fixing it would add', async () => {
    const shownPage = await render(<ScanScreen scanId={FINISHED} />);
    page = shownPage;
    await settle();
    const row = option(shownPage.container, 'llms.txt links');
    expect(row.textContent).toContain('Warning');
    expect(row.textContent).toContain('+1 point if fixed');
    await click(row);
    await settle();
    expect(openCheck(shownPage.container)).toBe('llms.txt links');
    expect(shownPage.container.textContent).toContain('1 of 2');
  });

  // Fails if someone rebuilds the check's head when the check changes, such as
  // by keying the whole pane on it: the pressed button would be replaced, and a
  // keyboard user would lose their place after every step.
  it('keeps focus on Next check as it steps to the next check listed', async () => {
    page = await render(<ScanScreen scanId={FINISHED} />);
    await settle();
    const next = button(page.container, 'Next check');
    next.focus();
    await click(next);
    await settle();
    expect(openCheck(page.container)).toBe('llms.txt links');
    expect(document.activeElement).toBe(next);
  });

  // Fails if someone stops clearing the chips when Fix next opens a check they
  // hide: the address would name the check while the pane stayed on another.
  it('shows the first check a chip leaves, and clears the chip when Fix next opens a check it hides', async () => {
    const shownPage = await render(<ScanScreen scanId={FINISHED} />);
    page = shownPage;
    await settle();
    const leftOut = [
      ...shownPage.container.querySelectorAll(
        '[data-slot="segmented-control-item"]',
      ),
    ].find((chip) => chip.textContent.startsWith('Left out'));
    if (!(leftOut instanceof HTMLElement)) throw new Error('no Left out chip');
    await click(leftOut);
    expect(openCheck(shownPage.container)).toBe('OpenAPI spec published');
    await click(button(shownPage.container, 'llms.txt links'));
    await settle();
    expect(openCheck(shownPage.container)).toBe('llms.txt links');
    expect(
      option(shownPage.container, 'llms.txt links').getAttribute(
        'aria-selected',
      ),
    ).toBe('true');
  });
});

describe('resource map', () => {
  // Two hosts, as the API groups them. Each host's rows come a page at a
  // time; the counts and groups come with every read, before the host and
  // cursor filters.
  const rows = {
    'acme.test': [
      {
        url: 'https://acme.test/',
        resourceId: null,
        fetched: true,
        links: [
          {
            url: 'https://acme.test/docs',
            resourceId: null,
            relation: 'link',
          },
          { url: null, resourceId: 'protocol:acp', relation: 'reference' },
        ],
      },
      {
        url: 'https://acme.test/docs?page=2',
        resourceId: null,
        fetched: false,
        links: [],
      },
    ],
    'docs.acme.test': [
      {
        url: 'https://docs.acme.test/start',
        resourceId: null,
        fetched: true,
        links: [],
      },
    ],
  } satisfies Record<string, AgentReadinessResourceMap['items']>;
  const read: URLSearchParams[] = [];

  function mapRead(query: URLSearchParams): AgentReadinessResourceMap {
    const fetched = query.get('fetched');
    const host = query.get('host');
    const matching = (name: keyof typeof rows) =>
      rows[name].filter(
        (row) => fetched === null || String(row.fetched) === fetched,
      );
    const hosts = (['acme.test', 'docs.acme.test'] as const).flatMap((name) => {
      const pages = matching(name);
      return pages.length === 0
        ? []
        : [
            {
              host: name,
              pages: pages.length,
              fetched: pages.filter((row) => row.fetched).length,
            },
          ];
    });
    const items =
      host === 'acme.test' || host === 'docs.acme.test'
        ? matching(host)
        : [...matching('acme.test'), ...matching('docs.acme.test')];
    const from = Number(query.get('cursor') ?? '0');
    // One row a page, so a host's second page is a read of its own.
    const limit = Math.min(1, Number(query.get('limit')));
    return {
      items: items.slice(from, from + limit),
      nextCursor: from + limit < items.length ? String(from + limit) : null,
      total: items.length,
      counts: { all: 3, fetched: 2, notFetched: 1 },
      hosts,
      graphComplete: false,
    };
  }

  function api(path: string) {
    if (path.includes('/resource-map?')) {
      const query = new URL(path, 'https://api.test').searchParams;
      read.push(query);
      return Promise.resolve(mapRead(query));
    }
    if (path.includes('/scans/')) return Promise.resolve(detail);
    return Promise.reject(new Error(`unexpected ${path}`));
  }

  const replaceState = window.history.replaceState.bind(window.history);
  let page: Awaited<ReturnType<typeof render>> | undefined;

  beforeEach(() => {
    mocked.api = api;
    mocked.role = 'member';
    prepareDom();
    read.length = 0;
    replaceState(null, '', '/');
    window.history.replaceState = (...args) => {
      replaceState(...args);
      window.dispatchEvent(new Event('replacestate'));
    };
  });

  afterEach(() => {
    page?.unmount();
    page = undefined;
    window.history.replaceState = replaceState;
  });

  const pageRows = (group: Element | undefined) =>
    [...(group?.querySelectorAll('li') ?? [])]
      .filter((row) => row.parentElement?.closest('li') === null)
      .map((row) => row.querySelector('.font-mono')?.textContent);

  const groups = (container: HTMLElement) => [
    ...container.querySelectorAll('[data-slot="collapsible"]'),
  ];

  // Fails if someone reads one flat list again, or counts pages from the
  // rows loaded instead of the server's counts, or loads more rows of every
  // host into one group.
  it('groups pages by host with server counts, reads each host on its own, and loads more inside a group', async () => {
    page = await render(<ResourceMapScreen scanId={FINISHED} />);
    await settle();
    const text = page.container.textContent;
    expect(text).toContain('Scan of');
    expect(text).toContain('pages or links may be missing');
    const tabs = [...page.container.querySelectorAll('[role="tab"]')].map(
      (tab) => tab.textContent,
    );
    expect(tabs).toEqual(['All3', 'Fetched2', 'Not fetched1']);
    expect(text).toContain('3 of 3 pages');

    const [acme, docs] = groups(page.container);
    expect(acme?.textContent).toContain('acme.test2 pages · 1 fetched');
    expect(docs?.textContent).toContain('docs.acme.test1 page · all fetched');
    // The first group opens on its own; the second is read once opened.
    expect(pageRows(acme)).toEqual(['/']);
    expect(read.map((query) => query.get('host'))).toEqual([null, 'acme.test']);

    await click(button(page.container, 'Load more pages'));
    await settle();
    expect(read.at(-1)?.get('host')).toBe('acme.test');
    expect(read.at(-1)?.get('cursor')).toBe('1');
    expect(pageRows(acme)).toEqual(['/', '/docs?page=2']);

    const docsTrigger = docs?.querySelector(
      '[data-slot="collapsible-trigger"]',
    );
    if (!(docsTrigger instanceof HTMLElement)) throw new Error('no docs group');
    await click(docsTrigger);
    await settle();
    expect(read.at(-1)?.get('host')).toBe('docs.acme.test');
    expect(pageRows(docs)).toEqual(['/start']);

    await click(button(page.container, 'Show links'));
    expect(acme?.textContent).toContain('Linkhttps://acme.test/docs');
    expect(acme?.textContent).toContain('Referenceprotocol:acp');
  });

  // Fails if someone filters the rows already loaded instead of asking the
  // server for the pages the tab names.
  it('asks the server for the pages a tab names', async () => {
    replaceState(null, '', '/?pages=not_fetched');
    page = await render(<ResourceMapScreen scanId={FINISHED} />);
    await settle();
    expect(read.every((query) => query.get('fetched') === 'false')).toBe(true);
    const [acme, docs] = groups(page.container);
    expect(acme?.textContent).toContain('acme.test1 page · none fetched');
    expect(docs).toBeUndefined();
    expect(pageRows(acme)).toEqual(['/docs?page=2']);
    expect(page.container.textContent).toContain('1 of 3 pages');
  });
});

describe('readiness settings', () => {
  // What the next settings read answers with.
  let stored: AgentReadinessSettings = settings;
  // Each settings write's body.
  const saved: unknown[] = [];

  function api(
    path: string,
    _schema: unknown,
    options?: { method?: string; body?: unknown },
  ) {
    if (path.endsWith('/settings') && options?.method === 'PUT') {
      saved.push(options.body);
      return Promise.resolve(stored);
    }
    if (path.endsWith('/settings')) return Promise.resolve(stored);
    return Promise.reject(new Error(`unexpected ${path}`));
  }

  let page: Awaited<ReturnType<typeof render>> | undefined;

  beforeEach(() => {
    mocked.api = api;
    prepareDom();
    stored = settings;
    saved.length = 0;
    mocked.role = 'admin';
    vi.mocked(toast.success).mockClear();
  });

  afterEach(() => {
    page?.unmount();
    page = undefined;
  });

  function intervalInput() {
    const input = page?.container.querySelector('input[role="spinbutton"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('no interval');
    return input;
  }

  // Steps the interval up a day with the arrow key, as a person would.
  async function stepUp(input: HTMLInputElement) {
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
      );
      await Promise.resolve();
    });
  }

  // Another admin saved meanwhile: the page reads the settings again, as it
  // does when the window regains focus.
  async function refetchWith(next: AgentReadinessSettings) {
    stored = next;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await Promise.resolve();
    });
    await settle();
  }

  it.each([
    {
      row: 'an untouched form takes the refreshed value',
      edit: false,
      shows: '10',
    },
    {
      row: 'an edited form keeps what the admin stepped to',
      edit: true,
      shows: '8',
    },
  ])('$row', async ({ edit, shows }) => {
    page = await render(<ReadinessSettingsScreen />);
    await settle();
    expect(intervalInput().value).toBe('7');
    if (edit) await stepUp(intervalInput());
    await refetchWith({ ...settings, intervalDays: 10 });
    expect(intervalInput().value).toBe(shows);
  });

  // Fails if someone takes the stepper out of the form, or saves without
  // saying so.
  it('saves the days the stepper shows and says the settings were saved', async () => {
    page = await render(<ReadinessSettingsScreen />);
    await settle();
    await stepUp(intervalInput());
    await click(button(page.container, 'Save'));
    await settle();
    expect(saved).toEqual([
      {
        enabled: true,
        intervalDays: 8,
        urls: [{ kind: 'docs', url: 'https://docs.acme.test/' }],
      },
    ]);
    expect(toast.success).toHaveBeenCalledWith('Settings saved');
  });

  // Fails if someone gives Members the Admin's editor, or hides the rows
  // from them instead of showing them read-only.
  it('shows a member every setting, read-only, with nothing to save', async () => {
    mocked.role = 'member';
    page = await render(<ReadinessSettingsScreen />);
    await settle();
    const text = page.container.textContent;
    expect(text).toContain('Only an Admin can change these settings.');
    expect(text).toContain('https://docs.acme.test/');
    expect(page.container.querySelector('form')).toBeNull();
    expect(text).not.toContain('Save');
    const enabled = page.container.querySelector('[role="switch"]');
    expect(enabled?.hasAttribute('disabled')).toBe(true);
    expect(intervalInput().value).toBe('7');
    expect(intervalInput().readOnly).toBe(true);
  });
});
