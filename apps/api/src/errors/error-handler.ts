import { publicErrorResponseSchema } from '@agentrail/contracts';
import { hasZodFastifySchemaValidationErrors } from '@fastify/type-provider-zod';
import {
  errorCodes,
  type FastifyPluginCallback,
  type FastifySchemaValidationError,
} from 'fastify';
import fastifyPlugin from 'fastify-plugin';

import {
  ApplicationError,
  InternalError,
  NotFoundError,
  PayloadTooLargeError,
  RequestTimeoutError,
  ValidationError,
} from './index.js';
import { translateDatabaseError } from './database-error.js';
import { reportException, type Telemetry } from '../observability/reporter.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The error this request was answered with, for its completion record. */
    errorAnswer: {
      readonly code: string;
      readonly name: string;
      readonly message: string;
    } | null;
    /**
     * A sentence a route adds to its 5xx answer: what the client may do about
     * the failure, never what failed. The MCP route's invitation to report it
     * is the one.
     */
    failureNote: string | null;
  }

  interface FastifyInstance {
    /**
     * Logs and reports a failure the answer does not show: the client is told
     * what happened (a change saved here whose sync failed), but the cause is
     * ours or the provider's to fix, and nothing else would tell anyone.
     */
    reportFailure(error: Error): void;
  }
}

// Every error Fastify itself raises, by class.
const FASTIFY_ERRORS = Object.values(errorCodes);

// The Fastify errors whose text repeats the URL the client sent.
const URL_ERRORS = [
  errorCodes.FST_ERR_BAD_URL,
  errorCodes.FST_ERR_MAX_PARAM_LENGTH,
  errorCodes.FST_ERR_INVALID_URL,
];

/**
 * Each field the schema refused, with what it requires. Zod's messages state
 * the requirement and never a value sent, except one: a key the request
 * should not have is named by Zod, and its name is the client's own text, so
 * it is answered without it. A failure of the whole part (no body at all) is
 * named by the part.
 */
function schemaMessage(
  issues: readonly FastifySchemaValidationError[],
  part: string | undefined,
): string {
  const lines = issues.map((issue) => {
    const field = issue.instancePath.slice(1).replaceAll('/', '.');
    if (issue.keyword === 'unrecognized_keys') {
      return `${field || (part ?? 'request')}: Remove the fields this request does not take`;
    }
    // Zod writes every issue's message; the type leaves it optional.
    return `${field || (part ?? 'request')}: ${issue.message ?? issue.keyword}`;
  });
  return `${lines.join('; ')}.`;
}

function publicError(
  error: unknown,
  fromAbortedBody: boolean,
): ApplicationError {
  if (error instanceof ApplicationError) return error;
  // Node raises ECONNRESET when the client disconnects during the body.
  // Fastify passes it through, outside its own error classes. The incoming
  // stream must own this error: an outbound reset is still our failure,
  // even if the client disconnected while that operation was pending.
  if (
    fromAbortedBody &&
    error instanceof Error &&
    'code' in error &&
    error.code === 'ECONNRESET'
  ) {
    return new ValidationError(
      'The request body was interrupted. Send the complete request again.',
      { cause: error },
    );
  }
  if (error instanceof errorCodes.FST_ERR_HANDLER_TIMEOUT) {
    return new RequestTimeoutError({ cause: error });
  }
  if (error instanceof errorCodes.FST_ERR_CTP_BODY_TOO_LARGE) {
    return new PayloadTooLargeError({ cause: error });
  }
  if (hasZodFastifySchemaValidationErrors(error)) {
    return new ValidationError(
      schemaMessage(error.validation, error.validationContext),
      { cause: error },
    );
  }
  if (URL_ERRORS.some((UrlError) => error instanceof UrlError)) {
    return new ValidationError(
      'This address is not a valid URL. Check it and try again.',
      { cause: error },
    );
  }
  // Fastify marks each error it raises with the status it means. A 4xx is
  // the client's mistake, found before any route ran (an unreadable body, a
  // media type no route reads), and is answered like any other invalid
  // request, in Fastify's own words, never as a failure.
  if (
    error instanceof Error &&
    FASTIFY_ERRORS.some(
      (FastifyError) =>
        error instanceof FastifyError &&
        error.statusCode !== undefined &&
        error.statusCode >= 400 &&
        error.statusCode < 500,
    )
  ) {
    return new ValidationError(error.message, { cause: error });
  }
  // Anything else -- a serializer that refused our own response, a named
  // failure of ours -- is not an answer the client is meant to get.
  return new InternalError();
}

/** What failed, for the completion record: Fastify's own code, else its class. */
function errorName(error: unknown): string {
  if (!(error instanceof Error)) return 'UnknownError';
  return 'code' in error &&
    typeof error.code === 'string' &&
    error.code.startsWith('FST_')
    ? error.code
    : error.name;
}

function safeResponse(error: ApplicationError, requestId: string) {
  const internal = new InternalError();
  const fallback = {
    code: internal.code,
    message: internal.message,
    requestId,
  };
  const parsed = publicErrorResponseSchema.safeParse({
    code: error.code,
    message: error.message,
    requestId,
  });

  return parsed.success
    ? { payload: parsed.data, statusCode: error.statusCode }
    : { payload: fallback, statusCode: 500 };
}

/** A 5xx answer with the sentence its route added, if it added one. */
function withFailureNote(
  response: ReturnType<typeof safeResponse>,
  note: string | null,
): ReturnType<typeof safeResponse> {
  if (response.statusCode < 500 || note === null) return response;
  return {
    ...response,
    payload: {
      ...response.payload,
      message: `${response.payload.message} ${note}`,
    },
  };
}

interface ErrorHandlerOptions {
  telemetry: Telemetry;
}

const registerErrorHandler: FastifyPluginCallback<ErrorHandlerOptions> = (
  app,
  { telemetry },
  done,
) => {
  app.decorateRequest('errorAnswer', null);
  app.decorateRequest('failureNote', null);
  app.decorate('reportFailure', (error: Error) => {
    // Also called from jobs (the lease sweep), so it names no request.
    app.log.error({ err: error }, 'failure reported');
    // The request's ids are the current work's, which the report takes.
    reportException(telemetry, error);
  });
  app.setErrorHandler((error, request, reply) => {
    const safeError = translateDatabaseError(error);
    const applicationError = publicError(
      safeError,
      request.raw.readableAborted && safeError === request.raw.errored,
    );
    const response = withFailureNote(
      safeResponse(applicationError, request.requestId),
      request.failureNote,
    );
    request.errorAnswer = {
      code: response.payload.code,
      name: errorName(safeError),
      message: response.payload.message,
    };
    if (response.statusCode >= 500) {
      // The public envelope stays minimal; the internal channel carries the
      // name, message, and stack needed to diagnose it.
      const report = () => {
        request.log.error({ err: safeError }, 'request failed');
        reportException(telemetry, safeError, {
          requestId: request.requestId,
          method: request.method,
          ...(request.routeOptions.url
            ? { route: request.routeOptions.url }
            : {}),
          statusCode: response.statusCode,
        });
      };
      // Fastify handles a rejected handler in its outer request context.
      // Re-enter only for reporting; response hooks must not inherit SDK state.
      if (request.journeyBackendScope) request.journeyBackendScope.run(report);
      else report();
    } else {
      // Expected 4xx outcomes are not incidents, but the rejection reason
      // (which field, which constraint) is what makes local development fast.
      request.log.debug({ err: safeError }, 'request rejected');
    }
    // A route that had set up a download before it failed leaves the
    // download's type, length and file name on the reply, and Fastify refuses
    // to send this envelope as an `application/x-tar`. They describe a body
    // that is not being sent, so they go -- from the raw response too, where
    // Fastify has already copied them by the time a stream fails.
    for (const header of [
      'content-type',
      'content-length',
      'content-disposition',
    ]) {
      reply.removeHeader(header);
      reply.raw.removeHeader(header);
    }
    reply.header('x-request-id', request.requestId);
    return reply.code(response.statusCode).send(response.payload);
  });
  app.setNotFoundHandler((request, reply) => {
    const response = safeResponse(
      new NotFoundError(
        'There is nothing at this address. Check the method and the path.',
      ),
      request.requestId,
    );
    request.errorAnswer = {
      code: response.payload.code,
      name: 'NotFoundError',
      message: response.payload.message,
    };
    reply.header('x-request-id', request.requestId);
    return reply.code(response.statusCode).send(response.payload);
  });
  done();
};

export const errorHandlerPlugin = fastifyPlugin(registerErrorHandler, {
  name: 'error-handler',
});
