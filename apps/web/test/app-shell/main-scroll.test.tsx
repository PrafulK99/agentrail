// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { AppShell } from '../../components/layout/app-shell';
import { routes } from '../../lib/routes';
import { prepareDom } from '../support/render';

let currentPathname: string = routes.analytics;

vi.mock('next/navigation', () => ({
  usePathname: () => currentPathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../../components/layout/app-sidebar', () => ({
  AppSidebar: () => <nav aria-label="sidebar" />,
}));
vi.mock('../../components/layout/system-banners', () => ({
  SystemBanners: () => null,
  useShellBanners: () => [],
}));
vi.mock('../../features/context/provider', () => ({
  ContextRefreshNotice: () => null,
}));
vi.mock('../../features/execution-quota/quota-gauge', () => ({
  QuotaGauge: () => null,
}));
vi.mock('../../features/ask-agentrail/ask-coon', () => ({
  AskCoon: () => null,
}));
vi.mock('../../features/ask-agentrail/chat-state', () => ({
  ChatProvider: ({ children }: { children: React.ReactNode }) => children,
  useChat: () => ({ open: false }),
}));

beforeAll(prepareDom);

beforeEach(() => {
  currentPathname = routes.analytics;
  document.cookie = 'sidebar_state=true; path=/';
});

afterEach(() => {
  document.body.innerHTML = '';
});

// Fails if someone removes the pathname-change scroll reset or the stable
// scrollbar gutter on <main id="main-content"> in AppShell.
it('resets main scroll position on pathname change and reserves a stable scrollbar gutter', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  const tree = () => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <AppShell>
          <div>Page content</div>
        </AppShell>
      </TooltipProvider>
    </QueryClientProvider>
  );

  await act(async () => {
    root.render(tree());
    await Promise.resolve();
  });

  const main = container.querySelector('main#main-content');
  expect(main).not.toBeNull();
  expect(main?.className).toContain('[scrollbar-gutter:stable]');

  if (main) {
    main.scrollTop = 320;
    main.scrollLeft = 40;
  }

  currentPathname = routes.workflows;
  await act(async () => {
    root.render(tree());
    await Promise.resolve();
  });

  expect(main?.scrollTop).toBe(0);
  expect(main?.scrollLeft).toBe(0);

  act(() => root.unmount());
  container.remove();
});
