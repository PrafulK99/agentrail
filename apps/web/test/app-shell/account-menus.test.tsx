// @vitest-environment jsdom
import { act } from 'react';
import { SidebarProvider } from '@agentrail/ui/components/sidebar';
import { beforeAll, expect, it, vi } from 'vitest';
import { OrganizationSwitcher } from '../../components/layout/organization-switcher';
import { SidebarAccount } from '../../components/layout/sidebar-account';
import { button, prepareDom, render } from '../support/render';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { firstName: 'Avery', lastName: 'Lee' } }),
}));

vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org', name: 'Northwind' },
    workspace: {
      id: 'workspace',
      name: 'Northwind Store',
      normalizedDomain: 'example.com',
    },
    role: 'admin',
  }),
}));

vi.mock('../../api/context/queries', () => ({
  useIdentity: () => ({ data: { email: 'avery@example.com' } }),
  useOrganizations: () => ({
    data: {
      pages: [
        {
          items: [
            { id: 'org', name: 'Northwind' },
            { id: 'other', name: 'Contoso' },
          ],
        },
      ],
    },
  }),
}));

vi.mock('../../features/tour/tour-context', () => ({
  useTour: () => ({ active: false }),
}));

vi.mock('../../lib/auth/actions', () => ({
  reauthenticate: vi.fn(),
}));

vi.mock('../../lib/auth/sign-out', () => ({
  signOutFromBrowser: vi.fn(),
}));

vi.mock('../../lib/auth/use-organization-transition', () => ({
  useOrganizationTransition: () => ({ pending: false, switchTo: vi.fn() }),
}));

beforeAll(prepareDom);

function openMenu(trigger: HTMLElement) {
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
  });
}

// Fails if the workspace name disappears from the trigger or current
// selection is conveyed only by the decorative checkmark.
it('announces the active workspace in the switcher', async () => {
  const { container, unmount } = await render(<OrganizationSwitcher />);
  try {
    openMenu(
      button(
        container,
        'Switch workspace (current workspace: Northwind Store)',
      ),
    );
    const entries = [...document.querySelectorAll('[role="menuitem"]')];
    const current = entries.find((entry) =>
      entry.textContent.includes('Northwind'),
    );
    const other = entries.find((entry) =>
      entry.textContent.includes('Contoso'),
    );
    expect(current?.getAttribute('aria-current')).toBe('true');
    expect(current?.getAttribute('aria-disabled')).toBe('true');
    expect(other?.getAttribute('aria-current')).toBeNull();
  } finally {
    unmount();
  }
});

// Fails if sign out reverts to the lighter decorative warning color.
it('uses the accessible warning ink for the sign-out row', async () => {
  const { container, unmount } = await render(
    <SidebarProvider>
      <SidebarAccount inSettings={false} />
    </SidebarProvider>,
  );
  try {
    openMenu(button(container, 'Avery Lee'));
    const signOut = [...document.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent === 'Sign out',
    );
    expect(signOut?.classList.contains('text-[var(--tone-warning-ink)]')).toBe(
      true,
    );
    expect(
      signOut?.classList.contains('focus:text-[var(--tone-warning-ink)]'),
    ).toBe(true);
    expect(signOut?.classList.contains('h-11')).toBe(true);
    expect(signOut?.classList.contains('px-3.5')).toBe(true);
    expect(signOut?.classList.contains('[&_svg]:size-4')).toBe(true);
  } finally {
    unmount();
  }
});
