import { z } from 'zod';

export const protectedResourceMetadataResponseSchema = z
  .object({
    resource: z.url(),
    authorization_servers: z.array(z.url()).length(1),
    scopes_supported: z.tuple([
      z.literal('discovery:read'),
      z.literal('product:access'),
    ]),
    bearer_methods_supported: z.tuple([z.literal('header')]),
  })
  .strict();

export const authMdResponseSchema = z.string();
