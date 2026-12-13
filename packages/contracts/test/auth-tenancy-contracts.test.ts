import { describe, expect, it } from 'vitest';

import { workspaceCreateRequestSchema } from '../src/index.js';

describe('auth tenancy request contracts', () => {
  it('rejects unknown keys and preserves canonical workspace input ownership', () => {
    expect(
      workspaceCreateRequestSchema.safeParse({
        name: 'Docs',
        websiteUrl: 'docs.example.com/product',
        unexpected: true,
      }).success,
    ).toBe(false);

    expect(
      workspaceCreateRequestSchema.parse({
        name: '  Docs  ',
        websiteUrl: '  docs.example.com/product  ',
      }),
    ).toEqual({
      name: 'Docs',
      websiteUrl: 'docs.example.com/product',
    });
    expect(
      workspaceCreateRequestSchema.parse({
        name: 'Docs',
        websiteUrl: 'https://docs.example.com/product',
      }).websiteUrl,
    ).toBe('https://docs.example.com/product');
    expect(
      workspaceCreateRequestSchema.parse({
        name: 'Docs',
        websiteUrl: 'http://docs.example.com',
      }).websiteUrl,
    ).toBe('http://docs.example.com');
    for (const websiteUrl of [
      'ftp://docs.example.com',
      'notaurl',
      'https://user:password@docs.example.com',
      'https://',
    ]) {
      expect(
        workspaceCreateRequestSchema.safeParse({ name: 'Docs', websiteUrl })
          .success,
        websiteUrl,
      ).toBe(false);
    }
  });
});
