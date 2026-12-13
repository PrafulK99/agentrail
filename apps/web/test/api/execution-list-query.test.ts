import { describe, expect, it } from 'vitest';
import { executionPageQuery } from '../../api/simulations/execution-page-query';
import { executionWindow } from '../../lib/execution-window';

describe('the executions list query', () => {
  // Fails if the page's date menu stops being sent with the list.
  it('sends the window, and sends nothing when every run is in view', () => {
    const now = new Date(2026, 8, 26, 23, 0, 0).getTime();
    const window = executionWindow('7d', now);
    const query = executionPageQuery({
      filters: {},
      search: '',
      page: 1,
      pageSize: 50,
      window,
    });
    expect(query.get('from')).toBe(
      new Date(2026, 8, 20, 0, 0, 0).toISOString(),
    );
    expect(query.get('to')).toBe(new Date(2026, 8, 27, 0, 0, 0).toISOString());
    const all = executionPageQuery({
      filters: {},
      search: '',
      page: 1,
      pageSize: 50,
    });
    expect(all.has('from')).toBe(false);
    expect(all.has('to')).toBe(false);
  });
});
