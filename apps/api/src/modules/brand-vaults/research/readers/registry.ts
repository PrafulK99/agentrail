import type { EntityRef, Finding, PackageRecord } from '../candidate.js';
import type { ExactReader } from './index.js';
import {
  EMPTY_OUTPUT,
  isRecord,
  parseJsonDocument,
  stringField,
  urlHost,
  urlPath,
} from './parse.js';

const NPM_HOST = 'registry.npmjs.org';
const PYPI_HOST = 'pypi.org';

/**
 * Package registries' JSON. The repository
 * comes from the registry's repository field only, never its homepage: a
 * homepage pointing at the company is not a link back. A registry search
 * gives the next round's package documents.
 */
export const registryReader: ExactReader = {
  name: 'registry',
  origin: 'registry',
  accepts(document) {
    const host = urlHost(document.url);
    if (host === NPM_HOST) return true;
    return (
      host === PYPI_HOST &&
      /^\/pypi\/[^/]+\/json\/?$/.test(urlPath(document.url) ?? '')
    );
  },
  read(document) {
    const body = parseJsonDocument('registry', document.url, document.text);
    if (!isRecord(body)) return EMPTY_OUTPUT;
    const path = urlPath(document.url) ?? '';
    if (urlHost(document.url) === PYPI_HOST)
      return readPypi(body, document.url);
    return readNpm(body, decodeURIComponent(path.replace(/^\//, '')));
  },
};

/** `git+https://github.com/mailer/mailer-node.git` → `https://github.com/mailer/mailer-node`. */
export function repositoryUrl(repository: unknown): string | null {
  const raw =
    typeof repository === 'string'
      ? repository
      : isRecord(repository)
        ? stringField(repository, 'url')
        : null;
  if (raw === null) return null;
  const shorthand = /^(?:github:)?([\w.-]+)\/([\w.-]+)$/.exec(raw);
  if (shorthand) return `https://github.com/${shorthand[1]}/${shorthand[2]}`;
  const cleaned = raw
    .replace(/^git\+/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/^ssh:\/\/git@/, 'https://')
    .replace(/^git@([^:]+):/, 'https://$1/')
    .replace(/\.git$/, '')
    .replace(/#.*$/, '');
  return URL.canParse(cleaned) ? cleaned : null;
}

/** The findings whose value is known; a null value states nothing. */
function stated(
  entity: EntityRef,
  values: readonly (readonly [Finding['attribute'], Finding['value'] | null])[],
): Finding[] {
  return values.flatMap(([attribute, value]) =>
    value === null ? [] : [{ entity, attribute, value, link: null }],
  );
}

function notFound(key: string) {
  return {
    findings: [],
    urls: [],
    packages: [{ key, status: 'not_found' as const }],
  };
}

function latestManifest(body: Record<string, unknown>) {
  const tags = isRecord(body['dist-tags']) ? body['dist-tags'] : {};
  const latest = stringField(tags, 'latest');
  const versions = isRecord(body.versions) ? body.versions : {};
  const time = isRecord(body.time) ? body.time : {};
  if (latest === null || !isRecord(versions[latest])) return null;
  return {
    version: latest,
    manifest: versions[latest],
    publishedAt: stringField(time, latest),
  };
}

function versionValue(latest: ReturnType<typeof latestManifest>) {
  return latest?.publishedAt
    ? { version: latest.version, published_at: latest.publishedAt }
    : null;
}

function readNpm(body: Record<string, unknown>, requested: string) {
  const name = stringField(body, 'name');
  if (name === null || stringField(body, 'error') !== null)
    return notFound(`npm:${requested}`);
  const latest = latestManifest(body);
  const manifest = latest?.manifest ?? {};
  const bins = binNames(manifest.bin, name);
  const cli = bins.length > 0;
  const entity: EntityRef = { kind: cli ? 'cli' : 'sdk', key: `npm:${name}` };
  const repository = repositoryUrl(body.repository ?? manifest.repository);
  const importable =
    !cli && (manifest.main !== undefined || manifest.exports !== undefined);
  const findings = stated(entity, [
    [
      'registry_package',
      { registry: 'npm', package: name, role: cli ? 'cli' : 'library' },
    ],
    ...bins.map((bin) => ['binary', { name: bin }] as const),
    // What the install probe runs: the latest release,
    // pinned, so a new release is a new probe.
    [
      'install_command',
      cli && latest !== null
        ? { command: `npm i -g ${name}@${latest.version}` }
        : null,
    ],
    ['import_name', importable ? { text: name } : null],
    ['language', cli ? null : { language: 'JavaScript' }],
    ['package_version', versionValue(latest)],
    ['source_repository', repository === null ? null : { url: repository }],
    [
      'former_name',
      stringField(manifest, 'deprecated') === null ? null : { text: name },
    ],
  ]);
  const record: PackageRecord = {
    key: entity.key,
    status: 'found',
    repository,
    registryName: null,
  };
  return { findings, urls: [], packages: [record] };
}

function binNames(bin: unknown, name: string): string[] {
  if (typeof bin === 'string') return [name.replace(/^@[^/]+\//, '')];
  return isRecord(bin) ? Object.keys(bin) : [];
}

/** PyPI's JSON API: the repository from a source link in `project_urls`, never `Homepage`. */
function readPypi(body: Record<string, unknown>, url: string) {
  const info = isRecord(body.info) ? body.info : {};
  const name = stringField(info, 'name');
  if (name === null)
    return notFound(
      `pypi:${/^\/pypi\/([^/]+)\//.exec(urlPath(url) ?? '')?.[1] ?? ''}`,
    );
  const entity: EntityRef = { kind: 'sdk', key: `pypi:${name}` };
  const projectUrls = isRecord(info.project_urls) ? info.project_urls : {};
  const source = Object.entries(projectUrls).find(
    ([label, link]) =>
      /^(source|source code|repository|code|github)$/i.test(label) &&
      typeof link === 'string',
  )?.[1];
  const repository = repositoryUrl(source);
  const version = stringField(info, 'version');
  const publishedAt = version === null ? null : uploadTime(body, version);
  const findings = stated(entity, [
    ['registry_package', { registry: 'pypi', package: name, role: 'library' }],
    ['language', { language: 'Python' }],
    [
      'package_version',
      version !== null && publishedAt !== null
        ? { version, published_at: publishedAt }
        : null,
    ],
    ['source_repository', repository === null ? null : { url: repository }],
  ]);
  const record: PackageRecord = {
    key: entity.key,
    status: 'found',
    repository,
    registryName: null,
  };
  return { findings, urls: [], packages: [record] };
}

function uploadTime(body: Record<string, unknown>, version: string) {
  const releases = isRecord(body.releases) ? body.releases : {};
  const files: unknown = releases[version];
  const first: unknown = Array.isArray(files) ? files[0] : undefined;
  return isRecord(first) ? stringField(first, 'upload_time_iso_8601') : null;
}
