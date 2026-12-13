import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// One self-contained HTML file per view, `VIEW=<name> vite build` building
// `<name>.html`. A host loads it into a sandboxed frame that may fetch
// nothing, so every script and style is inlined: a view loads no remote code.
const view = process.env.VIEW;

export default defineConfig({
  plugins: [
    react(),
    // Keep chunks available until Vite has collected their license texts.
    viteSingleFile({ deleteInlinedFiles: false }),
    {
      name: 'embed-view-licenses',
      generateBundle: {
        order: 'post',
        handler(_, bundle) {
          const licenses = bundle['licenses.md'];
          if (
            licenses?.type !== 'asset' ||
            typeof licenses.source !== 'string' ||
            !licenses.source.includes('Permission is hereby granted') ||
            !licenses.source.includes('Apache License')
          ) {
            this.error(
              'Expected MIT and Apache license texts for the bundled view',
            );
          }
          const text = licenses.source
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;');
          const html = bundle[`${view}.html`];
          if (
            html?.type !== 'asset' ||
            typeof html.source !== 'string' ||
            !html.source.includes('</body>')
          )
            this.error('Missing view HTML');
          html.source = html.source.replace(
            '</body>',
            () => `<pre hidden id="third-party-licenses">${text}</pre></body>`,
          );
          for (const name of Object.keys(bundle)) {
            if (
              name === 'licenses.md' ||
              name.endsWith('.js') ||
              name.endsWith('.css')
            )
              delete bundle[name];
          }
        },
      },
    },
  ],
  build: {
    license: { fileName: 'licenses.md' },
    outDir: 'dist',
    emptyOutDir: false,
    ...(view ? { rolldownOptions: { input: `${view}.html` } } : {}),
  },
});
