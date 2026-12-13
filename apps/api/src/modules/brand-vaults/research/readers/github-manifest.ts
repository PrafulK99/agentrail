import type { EntityRef, Finding } from '../candidate.js';
import type { ExactReader } from './index.js';
import {
  companyOwner,
  EMPTY_OUTPUT,
  isRecord,
  parseJsonDocument,
  ReaderParseError,
  stringField,
  urlHost,
  urlPath,
} from './parse.js';

interface RepositoryFile {
  readonly owner: string;
  readonly repo: string;
  readonly ref: string;
  readonly path: string;
  readonly filename: string;
  readonly isBlob: boolean;
}

const MANIFEST_FILES = new Set(['package.json', 'action.yml', 'action.yaml']);

function repositoryFile(url: string): RepositoryFile | null {
  const host = urlHost(url);
  const pathname = urlPath(url);
  if (host === null || pathname === null) return null;
  const segments = pathname.split('/').filter((segment) => segment !== '');
  if (host === 'raw.githubusercontent.com' && segments.length >= 4) {
    const [owner = '', repo = '', ref = '', ...rest] = segments;
    const filename = rest.at(-1) ?? '';
    return { owner, repo, ref, path: rest.join('/'), filename, isBlob: false };
  }
  if (host === 'github.com' && segments.length >= 5 && segments[2] === 'blob') {
    const [owner = '', repo = '', , ref = '', ...rest] = segments;
    const filename = rest.at(-1) ?? '';
    return { owner, repo, ref, path: rest.join('/'), filename, isBlob: true };
  }
  return null;
}

/**
 * Manifests read from a GitHub repository, public or through the workspace's
 * connection. The repository the file was read from is the
 * package's source. A manifest read through the workspace's connection is
 * the company's own file, so what it publishes is the company's.
 */
export const githubManifestReader: ExactReader = {
  name: 'github-manifest',
  origin: 'file',
  accepts(document) {
    const file = repositoryFile(document.url);
    return file !== null && MANIFEST_FILES.has(file.filename);
  },
  read(document, context) {
    const file = repositoryFile(document.url);
    if (file === null) return EMPTY_OUTPUT;
    const repository = `https://github.com/${file.owner}/${file.repo}`;
    if (file.filename === 'action.yml' || file.filename === 'action.yaml') {
      const folder = file.path.slice(
        0,
        Math.max(0, file.path.length - file.filename.length - 1),
      );
      const text = [file.owner, file.repo, folder]
        .filter((part) => part !== '')
        .join('/');
      const marker: EntityRef = {
        kind: 'marker',
        key: `github_action:${text}`,
      };
      return {
        findings: [
          {
            entity: marker,
            attribute: 'pattern',
            value: { kind: 'github_action', text },
            link: null,
          },
          ...companyOwner(marker, document, context),
        ],
        urls: [],
        packages: [],
      };
    }
    let manifest: unknown;
    try {
      manifest = parseJsonDocument(
        'github-manifest',
        document.url,
        document.text,
      );
    } catch (error) {
      // A GitHub web blob URL returns an HTML wrapper when fetched directly;
      // queue the raw file URL instead of failing manifest extraction.
      if (file.isBlob && error instanceof ReaderParseError) {
        return {
          findings: [],
          urls: [
            {
              url: `https://raw.githubusercontent.com/${file.owner}/${file.repo}/${file.ref}/${file.path}`,
              kind: 'file',
            },
          ],
          packages: [],
        };
      }
      throw error;
    }
    if (!isRecord(manifest)) return EMPTY_OUTPUT;
    const name = stringField(manifest, 'name');
    // A private workspace package, or a manifest with no name, publishes nothing.
    if (name === null || manifest.private === true) return EMPTY_OUTPUT;
    const bins =
      typeof manifest.bin === 'string'
        ? [name.replace(/^@[^/]+\//, '')]
        : isRecord(manifest.bin)
          ? Object.keys(manifest.bin)
          : [];
    const entity: EntityRef = {
      kind: bins.length > 0 ? 'cli' : 'sdk',
      key: `npm:${name}`,
    };
    const findings: Finding[] = [
      {
        entity,
        attribute: 'registry_package',
        value: {
          registry: 'npm',
          package: name,
          role: bins.length > 0 ? 'cli' : 'library',
        },
        link: null,
      },
      {
        entity,
        attribute: 'source_repository',
        value: { url: repository },
        link: null,
      },
      ...companyOwner(entity, document, context),
      ...bins.map((bin): Finding => ({
        entity,
        attribute: 'binary',
        value: { name: bin },
        link: null,
      })),
    ];
    return { findings, urls: [], packages: [] };
  },
};
