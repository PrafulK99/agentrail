import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { viewCopy } from '../src/shared/copy';
import type { ToolView } from '../src/shared/use-tool-view';
import { ViewFrame } from '../src/shared/view-frame';
import { fakeHost, render } from './render';

let view: Awaited<ReturnType<typeof render>> | undefined;
afterEach(() => view?.unmount());

function toolView(changes: Partial<ToolView>): ToolView {
  return {
    host: fakeHost().host,
    error: null,
    input: {},
    result: undefined,
    cancelled: null,
    fullScreen: false,
    ...changes,
  };
}

const page = z.object({ items: z.array(z.string()) }).strict();

// Fails if someone drops the cancelled state: a call the host cancelled
// sends no result, so the view would say "Loading…" for good.
it('says the request was cancelled instead of waiting for a result that will not come', async () => {
  view = await render(
    <ViewFrame
      view={toolView({ cancelled: { reason: 'user action' } })}
      schema={page}
    >
      {() => <p>The data</p>}
    </ViewFrame>,
  );

  expect(view.container.textContent).toBe(viewCopy.cancelled('user action'));
});

// Fails if someone hands the view a result without checking it against the
// tool's contract: a view built for one shape would render another as if it
// were that one, or break on it.
it('says it cannot read a result its contract does not describe', async () => {
  view = await render(
    <ViewFrame
      view={toolView({
        result: { content: [], structuredContent: { items: 'not a list' } },
      })}
      schema={page}
    >
      {(data) => <p>{data.items.join(', ')}</p>}
    </ViewFrame>,
  );

  expect(view.container.textContent).toBe(viewCopy.unreadable);
});
