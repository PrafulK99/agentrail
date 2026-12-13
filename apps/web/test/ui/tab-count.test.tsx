// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { Tabs, TabsList, TabsTrigger } from '@agentrail/ui/components/tabs';
import { prepareDom } from '../support/render';

describe('TabsTrigger count', () => {
  // Fails if a tab's count goes back to a bare number: the readiness
  // Resource map read "All 3907" right above "100 of 3,907 pages".
  it('writes a count with thousands separators', () => {
    prepareDom();
    const page = document.createElement('div');
    document.body.append(page);
    const root = createRoot(page);
    try {
      act(() =>
        root.render(
          <Tabs value="all">
            <TabsList>
              <TabsTrigger value="all" count={3907}>
                All
              </TabsTrigger>
            </TabsList>
          </Tabs>,
        ),
      );
      expect(page.querySelector('[data-slot="count-badge"]')?.textContent).toBe(
        '3,907',
      );
    } finally {
      act(() => root.unmount());
      page.remove();
    }
  });
});
