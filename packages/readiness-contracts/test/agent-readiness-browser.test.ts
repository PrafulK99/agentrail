import { expect, it } from 'vitest';
import { agentReadinessBrowserToolSchema } from '../src/index.js';

// Shaped like what Chrome's document.modelContext.getTools() reports on a
// page that registers its own tools (https://example.com/info): each with
// the opaque origin "null". One such page crashed the collector.
const tool = {
  name: 'get-page-content',
  description: 'Get the content of this page',
  inputSchemaJson: '{"type":"object","properties":{}}',
  origin: 'null',
  active: true,
};

// Fails if someone narrows `origin` back to an http(s) URL (the collector then
// exits without coverage on such a site), or widens it to any text.
it('keeps a WebMCP tool Chrome reports with an opaque origin', () => {
  expect(agentReadinessBrowserToolSchema.safeParse(tool).success).toBe(true);
  expect(
    agentReadinessBrowserToolSchema.safeParse({
      ...tool,
      origin: 'chrome-extension://abc',
    }).success,
  ).toBe(false);
});
