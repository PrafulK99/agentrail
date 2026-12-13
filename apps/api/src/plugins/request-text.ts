import type { FastifyPluginCallback } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

import { ValidationError } from '../errors/index.js';

const NUL_REFUSED =
  'The request contains a NUL character (U+0000), which text cannot hold. Remove it and try again.';
const LONE_SURROGATE_REFUSED =
  'The request contains half of a surrogate pair (U+D800 to U+DFFF on its own), which text cannot hold. Send the whole character, or remove it, and try again.';

function refusalOfText(text: string): string | null {
  if (text.includes('\u0000')) return NUL_REFUSED;
  return text.isWellFormed() ? null : LONE_SURROGATE_REFUSED;
}

/**
 * PostgreSQL cannot store the NUL character (U+0000) in text, and half a
 * surrogate pair is no character at all: `jsonb` refuses one, and a text
 * column quietly keeps U+FFFD in its place. Nothing a client sends needs
 * either, yet JSON can carry both, and query strings and path parameters can
 * carry a NUL. Refused here, before a route reads the request, each is
 * answered as the invalid request it is; let through, it fails in a query as
 * our error.
 *
 * Bodies a route reads as raw bytes (the WorkOS webhook's) are not text.
 */
export function refusalOf(value: unknown): string | null {
  // A loop over what is left to read, not recursion: a body nested as deep
  // as the size limit allows would overflow the call stack.
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === 'string') {
      const refusal = refusalOfText(next);
      if (refusal !== null) return refusal;
    } else if (Array.isArray(next)) {
      for (const item of next) pending.push(item);
    } else if (
      next !== null &&
      typeof next === 'object' &&
      !Buffer.isBuffer(next)
    ) {
      for (const [key, entry] of Object.entries(next)) {
        const refusal = refusalOfText(key);
        if (refusal !== null) return refusal;
        pending.push(entry);
      }
    }
  }
  return null;
}

const registerRequestText: FastifyPluginCallback = (app, _options, done) => {
  app.addHook('preValidation', (request, _reply, next) => {
    // What the runner and the worker send is ours: text like this there is
    // our bug, and it fails as one.
    if (request.routeOptions.url?.startsWith('/internal/')) {
      next();
      return;
    }
    const refusal =
      refusalOf(request.params) ??
      refusalOf(request.query) ??
      refusalOf(request.body);
    next(refusal === null ? undefined : new ValidationError(refusal));
  });
  done();
};

export const requestTextPlugin = fastifyPlugin(registerRequestText, {
  name: 'request-text',
});
