import { useMemo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remend from 'remend';
import { cn } from '../lib/utils';

// Markdown written elsewhere, such as an agent's reply, shown formatted in the
// surrounding font. Raw HTML in it stays text, a link that could run script
// loses its target, and a link opens in a new tab. An image shows as its alt
// text, or its address when it has none, with the address on hover, so
// viewing the text fetches nothing from wherever it points.
//
// `localLink`, when given, draws a link to a path of this app (`/runs/1`), so
// the app can open it in place with its own router.
//
// `streaming` is for text still arriving: remend (the completion Streamdown
// uses) closes what the text has opened so far, so a half-written link shows
// as its words alone rather than as `[words](/path?…`, and an unclosed `**`
// does not show its asterisks. The text arrived whole renders as it is.
export function Markdown({
  children,
  className,
  localLink,
  streaming = false,
}: {
  children: string;
  className?: string;
  localLink?: (href: string, children: ReactNode) => ReactNode;
  streaming?: boolean;
}) {
  const components = useMemo(
    () => (localLink ? withLocalLinks(localLink) : COMPONENTS),
    [localLink],
  );
  return (
    <div className={cn(MARKDOWN_STYLES, className)}>
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {streaming ? remend(children, { linkMode: 'text-only' }) : children}
      </ReactMarkdown>
    </div>
  );
}

function withLocalLinks(
  localLink: (href: string, children: ReactNode) => ReactNode,
): Components {
  return {
    ...COMPONENTS,
    a: ({ href, title, children }) =>
      // `//host` and `/\host` leave the app; browsers read both as a host.
      href !== undefined && /^\/(?![/\\])/.test(href) ? (
        localLink(href, children)
      ) : (
        <a href={href} title={title} target="_blank" rel="noreferrer">
          {children}
        </a>
      ),
  };
}

const REMARK_PLUGINS = [remarkGfm];

const COMPONENTS: Components = {
  a: ({ href, title, children }) => (
    <a href={href} title={title} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  // Markdown names an image by its URL, never by a Blob. Text, not a link: an
  // image is often the text of a link already.
  img: ({ src, alt }) => {
    const url = typeof src === 'string' ? src : undefined;
    return <span title={url}>{alt || url}</span>;
  },
};

const MARKDOWN_STYLES = [
  // Markdown breaks its own lines, whatever the text around it does.
  'flex min-w-0 flex-col gap-2 break-words whitespace-normal',
  '[&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold',
  '[&_:is(ul,ol)]:pl-5 [&_ol]:list-decimal [&_ul]:list-disc [&_li]:my-0.5',
  '[&_a]:text-[var(--color-text-accent)] [&_a]:underline [&_a]:underline-offset-2',
  '[&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground',
  '[&_pre]:overflow-x-auto [&_pre]:border [&_pre]:bg-background [&_pre]:p-3',
  '[&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1',
  // A table wider than the text scrolls inside itself, not the page.
  '[&_table]:block [&_table]:w-fit [&_table]:max-w-full [&_table]:overflow-x-auto',
  '[&_:is(th,td)]:border [&_:is(th,td)]:px-2 [&_:is(th,td)]:py-1 [&_th]:text-left',
].join(' ');
