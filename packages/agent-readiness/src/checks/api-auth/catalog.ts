import { pageFor } from '../foundations/http.js';
import type {
  CaptureBundle,
  Observation,
  Assertion,
  Finding,
} from '@agentrail/readiness-contracts';
import type { CheckDefinition } from '../../domain/check.js';
import { assertion, finding, unavailable } from '../foundations/http.js';
import { inspectOpenapi } from './openapi.js';
import { inspectGraphql } from './graphql.js';
import { inspectApiCatalog } from './api-catalog.js';
import { inspectOAuthServer } from './oauth-server.js';
import { inspectOAuthResource } from './oauth-resource.js';
import { inspectAuthMd, authMdCoverage } from './auth-md.js';
import { metadata, selected, type MetadataOperation } from './metadata.js';
const families = [
  [
    'openapi',
    'OpenAPI',
    'api.description',
    ['Swagger-2.0', 'OpenAPI-3.0.4', 'OpenAPI-3.1.2', 'OpenAPI-3.2.0'],
    inspectOpenapi,
  ],
  [
    'graphql',
    'GraphQL',
    'graphql.introspection',
    ['GraphQL-September2025'],
    inspectGraphql,
  ],
  [
    'api-catalog',
    'API catalog',
    'api.catalog',
    ['RFC9727', 'RFC9264'],
    inspectApiCatalog,
  ],
  [
    'oauth-server',
    'OAuth server metadata',
    'oauth.authorization-server',
    ['RFC8414'],
    inspectOAuthServer,
  ],
  [
    'oauth-resource',
    'OAuth resource metadata',
    'oauth.protected-resource',
    ['RFC9728'],
    inspectOAuthResource,
  ],
  [
    'auth-md',
    'auth.md',
    'auth.instructions',
    ['WorkOS-auth.md-2026-09-10'],
    inspectAuthMd,
  ],
] as const;
export const apiAuthProtocolDefinitions: readonly CheckDefinition[] =
  families.map(([family, name, operation, versions, inspect]) => ({
    id: 'protocol.' + family,
    name,
    version: '1.0.0',
    family,
    maturity: family === 'auth-md' ? 'heuristic' : 'standard',
    supportedVersions: versions,
    mergesRepeats: true,
    parts: null,
    evaluate: (b) =>
      selected(b, operation).map((o) =>
        finding('protocol.' + family, o.resourceId, o.surfaceIds, [
          ...inspect(o, b),
          ...(family === 'auth-md' ? [authMdCoverage(o)] : []),
        ]),
      ),
  }));
function inspect(o: Observation, b: CaptureBundle): readonly Assertion[] {
  const f = families.find(
    ([, , operation]) => operation === metadata(o)?.operation,
  );
  return f ? f[4](o, b) : [];
}
function aggregate(
  b: CaptureBundle,
  id: string,
  operations: readonly MetadataOperation[],
  ids: readonly string[],
): Finding[] {
  return b.surfaces.map((surface) => {
    const relevant = b.observations.filter(
      (o) =>
        o.surfaceIds.includes(surface.id) &&
        operations.includes(metadata(o)?.operation as MetadataOperation),
    );
    const selected = relevant.filter((o) => metadata(o)?.advertised);
    const entry = pageFor(b, surface.url);
    const incomplete =
      !entry ||
      !!unavailable(entry) ||
      !entry.response.headers.some(
        (h) =>
          h.name === 'x-agentrail-metadata-coverage' && h.value === 'complete',
      ) ||
      [entry, ...relevant].some(
        (o) =>
          !!unavailable(o) ||
          o.response.headers.some(
            (h) =>
              [
                'x-agentrail-link-coverage',
                'x-agentrail-challenge-coverage',
                'x-agentrail-metadata-coverage',
              ].includes(h.name) && h.value === 'incomplete',
          ),
      );
    const evaluated = selected.flatMap((o) => inspect(o, b));
    return finding(
      id,
      surface.url,
      [surface.id],
      ids.map((assertionId) => {
        const a = evaluated.filter((x) => x.id === assertionId);
        const failure = a.find((x) => x.outcome === 'fail');
        if (failure)
          return {
            ...failure,
            evidenceIds: [...new Set(a.flatMap((x) => x.evidenceIds))],
          };
        const unknown = a.find((x) => x.outcome === 'unverified');
        if (incomplete || unknown || (selected.length > 0 && !a.length))
          return assertion(
            assertionId,
            'unverified',
            unknown?.reasonCode ?? 'metadata.discovery_incomplete',
            [...relevant, ...(entry ? [entry] : [])],
          );
        const applies = a.some((x) => x.outcome === 'pass');
        return assertion(
          assertionId,
          applies ? 'pass' : 'not_applicable',
          applies ? 'metadata.valid' : 'metadata.not_advertised',
          selected,
        );
      }),
    );
  });
}
export const apiAuthCapabilityDefinitions: readonly CheckDefinition[] = [
  {
    id: 'capability.api-description',
    name: 'API description',
    family: 'api-description',
    ids: ['document-schema', 'required-references'],
    operations: ['api.description', 'graphql.introspection', 'api.catalog'],
  },
  {
    id: 'capability.authentication',
    name: 'Sign-in metadata',
    family: 'authentication',
    ids: ['metadata-shape', 'metadata-consistency'],
    operations: [
      'oauth.authorization-server',
      'oauth.protected-resource',
      'auth.instructions',
    ],
  },
].map((d) => ({
  id: d.id,
  name: d.name,
  version: '1.0.3',
  family: d.family,
  maturity: 'standard',
  supportedVersions: ['agentrail-api-auth-v1'],
  mergesRepeats: false,
  parts: d.ids,
  evaluate: (b) =>
    aggregate(b, d.id, d.operations as MetadataOperation[], d.ids),
}));
