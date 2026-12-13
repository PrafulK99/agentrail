// @vitest-environment jsdom
import { beforeAll, expect, it } from 'vitest';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { McpIcon, WebMcpIcon } from '../../components/protocol-icons';
import { prepareDom, render } from '../support/render';

beforeAll(prepareDom);

// Fails if the MCP glyph loses its loops or stops taking an icon's size and
// class, or the WebMCP mark drops its browser frame. Cloud's MCP Hosting row
// uses the same glyph.
it('renders the official glyph and its browser counterpart as themed SVGs', async () => {
  const { container, unmount } = await render(
    <>
      <McpIcon size={16} className="size-4" aria-hidden="true" />
      <WebMcpIcon aria-label="WebMCP" />
    </>,
  );
  try {
    const [mcp, webMcp] = container.querySelectorAll('svg');
    expect(mcp?.getAttribute('width')).toBe('16');
    expect(mcp?.getAttribute('class')).toBe('size-4');
    expect(mcp?.getAttribute('aria-hidden')).toBe('true');
    expect(mcp?.querySelectorAll('g[stroke="currentColor"] path')).toHaveLength(
      3,
    );
    expect(webMcp?.querySelector('rect')).not.toBeNull();
    expect(webMcp?.querySelector('g g')?.innerHTML).toBe(
      mcp?.querySelector('g')?.innerHTML,
    );
  } finally {
    unmount();
  }
});

// Fails if the dark variant points at the light artwork.
it('selects a different raccoon illustration for each theme', async () => {
  const { container, unmount } = await render(<RaccoonIllustration />);
  try {
    const [light, dark] = container.querySelectorAll('img');
    expect(light?.getAttribute('src')).toContain('raccoon-light.png');
    expect(light?.classList.contains('dark:hidden')).toBe(true);
    expect(dark?.getAttribute('src')).toContain('raccoon-dark.png');
    expect(dark?.classList.contains('dark:block')).toBe(true);
  } finally {
    unmount();
  }
});
