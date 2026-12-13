// Bundles the CLI into dist/ with esbuild. The three @agentrail/*
// workspace packages (engine, probe, contracts) are private and never
// published, so they are inlined; every other package stays an ordinary npm
// dependency of agentrail-cli, installed with its own license. Chunks sit
// flat in dist/ so `../package.json` from any of them is this package's.
//
// It also copies the root LICENSE, NOTICE and LICENSES/ into cli/, so the
// npm package carries the attributions of the specifications the bundled
// engine vendors.
import { cp, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const cli = dirname(dirname(fileURLToPath(import.meta.url)));
const root = dirname(cli);

const bundledPackages = new Set([
  '@agentrail/agent-readiness',
  '@agentrail/readiness-contracts',
  '@agentrail/readiness-probe',
]);

/** Inline the readiness workspace packages; leave other imports to node_modules. */
const workspaceOnly = {
  name: 'workspace-only',
  setup(builder) {
    builder.onResolve({ filter: /^[^./]/ }, (args) =>
      bundledPackages.has(args.path.split('/', 2).join('/'))
        ? undefined
        : { path: args.path, external: true },
    );
  },
};

await rm(join(cli, 'dist'), { recursive: true, force: true });
await build({
  absWorkingDir: cli,
  entryPoints: ['src/cli.ts'],
  outdir: 'dist',
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  chunkNames: '[name]-[hash]',
  legalComments: 'eof',
  logLevel: 'warning',
  plugins: [workspaceOnly],
});

for (const name of ['LICENSE', 'NOTICE']) {
  await cp(join(root, name), join(cli, name));
}
await rm(join(cli, 'LICENSES'), { recursive: true, force: true });
await cp(join(root, 'LICENSES'), join(cli, 'LICENSES'), { recursive: true });

const files = await readdir(join(cli, 'dist'));
const upstream = files.filter((name) => name.endsWith('.upstream'));
if (upstream.length > 0) {
  throw new Error(`dist/ holds upstream copies: ${upstream.join(', ')}`);
}
