import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { CallToolResult } from '@modelcontextprotocol/client';
import { vi } from 'vitest';
import type { ViewHost } from '../src/shared/host';

/** A host whose tool calls answer from `answers`, by tool name. */
export function fakeHost(answers: Record<string, CallToolResult> = {}) {
  const callTool = vi.fn((name: string) => {
    const answer = answers[name];
    return answer
      ? Promise.resolve(answer)
      : Promise.reject(new Error(`unexpected tool ${name}`));
  });
  const openLink = vi.fn(() => Promise.resolve());
  const host: ViewHost = { callTool, openLink };
  return { host, callTool, openLink };
}

export async function render(view: ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(view);
    await Promise.resolve();
  });
  return {
    container,
    async click(label: string) {
      const button = [...container.querySelectorAll('button')].find(
        (one) => one.textContent === label,
      );
      if (!button) throw new Error(`No button "${label}"`);
      await act(async () => {
        button.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}
