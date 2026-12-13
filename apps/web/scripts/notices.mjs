// Include the production graph, even when Next tree-shakes a dependency.
// pnpm groups versions by license. Read every installed copy's own notices.
// Run from the app being built, with its package name: Core Web by default,
// or `node <this script> <app-package-name>` from another app. The fonts
// and license texts Core ships come from beside this script; the agent icon
// credits and the installed packages come from the app being built.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const pnpm = process.env.npm_execpath;
const isJsPnpm = Boolean(pnpm && /\.[cm]?js$/iu.test(pnpm));
const pnpmCommand = pnpm ? (isJsPnpm ? process.execPath : pnpm) : 'pnpm';
const pnpmPrefixArgs = isJsPnpm ? [pnpm] : [];
const app = process.argv[2] ?? '@agentrail/web';
const coreWeb = join(import.meta.dirname, '..');

const packages = JSON.parse(
  execFileSync(
    pnpmCommand,
    [
      ...pnpmPrefixArgs,
      '--filter',
      `${app}...`,
      'licenses',
      'list',
      '--prod',
      '--json',
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  ),
);
const sections = new Set();
const isNotice = (file) => /^(licen[cs]e|copying|notice)([.-]|$)/iu.test(file);
for (const { name, paths, license } of Object.values(packages).flat()) {
  for (const dir of paths) {
    const { version } = JSON.parse(
      readFileSync(join(dir, 'package.json'), 'utf8'),
    );
    const files = readdirSync(dir, { withFileTypes: true })
      .filter((file) => file.isFile() && isNotice(file.name))
      .map((file) => file.name)
      .sort();
    const texts = files.map((file) =>
      readFileSync(join(dir, file), 'utf8').trim(),
    );
    // Next ships precompiled third-party code outside the pnpm graph.
    if (name === 'next') {
      const compiled = join(dir, 'dist/compiled');
      for (const file of readdirSync(compiled, {
        recursive: true,
        withFileTypes: true,
      })) {
        if (!file.isFile() || !isNotice(file.name)) continue;
        const path = join(file.parentPath, file.name);
        const label = relative(dir, path).split(sep).join('/');
        texts.push(`next/${label}\n\n${readFileSync(path, 'utf8').trim()}`);
      }
      texts.sort();
    }
    if (!texts.length) texts.push(supplement(name, version, license, dir));
    sections.add([`${name}@${version} (${license})`, ...texts].join('\n\n'));
  }
}
for (const file of ['OFL.txt', 'OFL-outfit.txt']) {
  sections.add(readFileSync(join(coreWeb, 'app/fonts', file), 'utf8'));
}
sections.add(readFileSync('public/agents/NOTICE.md', 'utf8'));
const report = [...sections]
  .sort()
  .join('\n\n----------------------------------------\n\n');
if (
  !report.includes('next/dist/compiled/react/LICENSE') ||
  !report.includes('react@') ||
  !report.includes('Copyright (c) Meta Platforms') ||
  !report.includes('SIL OPEN FONT LICENSE')
)
  throw new Error('Incomplete web license report');
writeFileSync('public/third-party-notices.txt', report);

// These releases declare their licenses but omit a standalone license file.
// Keep the upstream attribution with the standard MIT grant. The five other
// MIT packages below publish the entire grant in their README.
function supplement(name, version, license, dir) {
  const id = `${name}@${version}`;
  if (license === 'MIT') {
    if (name === '@next/env' || name.startsWith('@next/swc-'))
      return readFileSync('node_modules/next/license.md', 'utf8');
    const mit = readFileSync('node_modules/react/LICENSE', 'utf8');
    if (id === 'server-only@0.0.1' || id === 'client-only@0.0.1') return mit;
    const credits = new Map([
      [
        'abstract-logging@2.0.1',
        'Copyright © 2026 James Sumners (https://jsumners.mit-license.org/)',
      ],
      [
        '@posthog/browser-common@0.9.12',
        'Copyright 2020 Posthog / Hiberly, Inc.',
      ],
      ['eastasianwidth@0.2.0', 'Copyright komagata'],
      ['koa-compose@4.1.0', 'Copyright (c) 2013 TJ Holowaychuk tj@apex.sh'],
      [
        'react-remove-scroll-bar@2.3.8',
        'Copyright (c) 2025 Anton Korzunov <thekashey@gmail.com>',
      ],
      ['tr46@0.0.3', 'Copyright (c) Sebastian Mayr'],
    ]);
    const credit = credits.get(id);
    if (credit) return mit.replace(/^Copyright .*$/mu, credit);
    const readme = readdirSync(dir).find((file) =>
      /^readme[.]md$/iu.test(file),
    );
    if (readme) {
      const text = readFileSync(join(dir, readme), 'utf8');
      const grant = text.match(
        /Copyright[^\n]+\s+Permission is hereby granted[\s\S]*?DEALINGS\s+IN\s+THE\s+SOFTWARE[.]/iu,
      );
      if (grant)
        return grant[0].replaceAll('&lt;', '<').replaceAll('&gt;', '>');
    }
  }
  if (
    id === '@bufbuild/protobuf@2.17.0' &&
    license === '(Apache-2.0 AND BSD-3-Clause)'
  ) {
    const source = readFileSync(join(dir, 'dist/esm/wire/varint.js'), 'utf8');
    const bsd = source.match(
      /^\/\/ Copyright 2008 Google Inc[^]*?(?=\n\/\*\*)/u,
    );
    if (!bsd) throw new Error(`Missing BSD attribution for ${id}`);
    return [
      'Copyright 2021-2026 Buf Technologies, Inc.',
      readFileSync(join(coreWeb, '../../LICENSE'), 'utf8'),
      bsd[0],
    ].join('\n\n');
  }
  if (
    name.startsWith('@img/sharp-libvips-') &&
    license === 'LGPL-3.0-or-later'
  ) {
    // https://www.gnu.org/licenses/{lgpl,gpl}-3.0.txt
    return [
      join(dir, 'README.md'),
      join(dir, 'versions.json'),
      join(import.meta.dirname, 'licenses/LGPL-3.0.txt'),
      join(import.meta.dirname, 'licenses/GPL-3.0.txt'),
    ]
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n\n');
  }
  throw new Error(`Missing license text for ${id} (${license})`);
}
