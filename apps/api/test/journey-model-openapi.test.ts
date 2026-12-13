import { readFileSync } from 'node:fs';

import { journeyModelSchema } from '@agentrail/contracts';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { expect, it } from 'vitest';
import { z } from 'zod';

const record = z.record(z.string(), z.unknown());

function modelSchema(path: string) {
  const document: unknown = JSON.parse(
    readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'),
  );
  const nodes = [
    'paths',
    path,
    'get',
    'responses',
    '200',
    'content',
    'application/json',
    'schema',
    'anyOf',
    0,
    'properties',
    'behaviour',
    'properties',
    'model',
  ];
  return record.parse(
    nodes.reduce<unknown>(
      (value, key) =>
        typeof key === 'number'
          ? z.array(z.unknown()).parse(value)[key]
          : record.parse(value)[key],
      document,
    ),
  );
}

// Fails if OpenAPI publishes nullable without an explicit object type.
it('accepts declared, observed and absent attribution in both journey inspection specs', () => {
  const ajv = new Ajv2020();
  const values = [
    { name: 'example-model', basis: 'declared' },
    { name: 'example-model', basis: 'observed', p: 0.95 },
    null,
  ];
  for (const path of [
    '/v1/workspaces/{workspaceId}/journeys/{journeyId}/inspection',
    '/v1/product-tour/journeys/{journeyId}/inspection',
  ]) {
    const validate = ajv.compile(modelSchema(path));
    expect(values.map((value) => validate(value))).toEqual([true, true, true]);
  }
  expect(
    values.map((value) => journeyModelSchema.safeParse(value).success),
  ).toEqual([true, true, true]);
  expect(
    journeyModelSchema.safeParse({ name: 'example-model', basis: 'observed' })
      .success,
  ).toBe(false);
  expect(
    journeyModelSchema.safeParse({
      name: 'example-model',
      basis: 'declared',
      p: 0.95,
    }).success,
  ).toBe(false);
});
