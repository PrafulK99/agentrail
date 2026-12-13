import {
  attributeValueSchemas,
  testCredentialKindsFor,
  type BrandEntityKind,
  type TestCredential,
  type TestCredentialPutRequest,
  type BrandVaultResponse,
} from '@agentrail/contracts';
import { runAccessCopy } from './copy';

/** The kinds of credential a surface takes; the API refuses any other. */
export function credentialKindsForSurface(
  kind: BrandEntityKind,
): readonly TestCredentialPutRequest['kind'][] {
  return testCredentialKindsFor(kind).filter(
    (credential): credential is TestCredentialPutRequest['kind'] =>
      credential !== 'emailed_code',
  );
}

export function credentialSurfaces(
  vault: BrandVaultResponse,
  credentials: readonly TestCredential[],
) {
  const storedTargets = new Set(
    credentials.map((credential) => credential.surfaceEntityId),
  );
  return vault.entities.flatMap((entity) => {
    if (
      credentialKindsForSurface(entity.kind).length === 0 &&
      !storedTargets.has(entity.id)
    )
      return [];
    const nameFact = entity.facts.find((fact) => fact.attribute === 'name');
    const name = nameFact
      ? attributeValueSchemas.name.parse(nameFact.value).text
      : runAccessCopy.unnamedSurface(entity.kind);
    const hostFact = entity.facts.find((fact) => fact.attribute === 'host');
    const host = hostFact
      ? attributeValueSchemas.host.parse(hostFact.value).host
      : null;
    // An MCP server's OAuth sign-in starts at the server's own address.
    const transport = entity.facts
      .filter((fact) => fact.attribute === 'transport')
      .map((fact) => attributeValueSchemas.transport.parse(fact.value))
      .find((value) => value.kind === 'remote');
    const address = transport?.kind === 'remote' ? transport.url : null;
    return [{ id: entity.id, kind: entity.kind, name, host, address }];
  });
}

export type CredentialSurface = ReturnType<typeof credentialSurfaces>[number];
