import type { Readable } from 'node:stream';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { BlobBackendError } from '@agentrail/blob-storage';
import type { FastifyPluginAsync } from 'fastify';

import { ConflictError, ValidationError } from '../../errors/index.js';
import { storageRefusedCode } from './attempts/attempt-record-store.js';
import type { CaptureSandboxService } from './capture-service.js';
import { captureScopeOf, captureTokenCheck } from './capture-token-check.js';
import {
  brandCaptureSandboxReportSchema,
  captureDocumentHeadersSchema,
  captureDocumentParamsSchema,
  captureDocumentStoredResponseSchema,
  captureParamsSchema,
  captureReportResponseSchema,
} from './schema.js';

export interface CaptureInternalRoutesOptions {
  readonly captures: CaptureSandboxService;
  /** Logged and sent to Sentry: only a person can fix what these name. */
  readonly reportFailure: (error: Error) => void;
}

/**
 * A capture document whose bytes are not the SHA-256 it is named by (a
 * partial file a stopped collector left): not stored, and reported, as the
 * worker keeps it as a problem.
 */
export class CaptureDocumentNameError extends Error {
  override readonly name = 'CaptureDocumentNameError';
}

/**
 * Storage refused a capture document for good (`isStorageRefusal`): S3's
 * words are the cause. The request has ended; only a person can fix the
 * bucket or its permissions.
 */
export class CaptureDocumentStorageError extends Error {
  override readonly name = 'CaptureDocumentStorageError';
}

/**
 * The collector stops on a 409 and tries a 5xx again, so a refusal no retry
 * can pass is reported here, once, and answered as an ended request.
 */
function storageRefused(
  reportFailure: (error: Error) => void,
  error: BlobBackendError,
): ConflictError {
  // S3's request id stays on the cause, out of the title, so one refusal
  // groups as one issue.
  reportFailure(
    new CaptureDocumentStorageError(
      `Storing a capture document failed: S3 ${error.operation} answered ${storageRefusedCode(error)}`,
      { cause: error },
    ),
  );
  return new ConflictError(
    'This capture request has ended because its document could not be stored, so it takes no more documents.',
  );
}

/**
 * What a capture request's sandbox sends, from outside our network, when
 * `BRAND_CAPTURE_PATH` is `sandbox`: each
 * document the collector read, then the results. The readiness worker's two
 * jobs, so the documents land under the same keys and the report writes the
 * same rows as the worker's `capture-report`. The capture token is checked
 * on `onRequest`, before any body is read (`capture-token-check.ts`).
 *
 * A document is streamed into the store as it arrives, never parsed: the
 * upload route sits in its own plugin with one parser that hands the raw
 * stream on, as the attempts' record upload does.
 */
export const captureInternalRoutes: FastifyPluginAsync<
  CaptureInternalRoutesOptions
> = async (app, { captures, reportFailure }) => {
  app.addHook('onRequest', captureTokenCheck(captures.tokenSecret));

  await app.register((uploads) => {
    uploads.removeAllContentTypeParsers();
    uploads.addContentTypeParser('*', (_request, payload, done) => {
      done(null, payload);
    });
    uploads.withTypeProvider<ZodTypeProvider>().put(
      '/internal/brand-captures/:captureRequestId/documents/:sha256',
      {
        schema: {
          params: captureDocumentParamsSchema,
          headers: captureDocumentHeadersSchema,
          response: { 200: captureDocumentStoredResponseSchema },
        },
      },
      async (request) => {
        const outcome = await captures.storeDocument(
          captureScopeOf(request),
          request.params.captureRequestId,
          {
            sha256: request.params.sha256,
            body: request.body as Readable,
            byteCount: request.headers['content-length'],
          },
        );
        if (outcome.kind === 'storage_refused') {
          const answer = storageRefused(reportFailure, outcome.error);
          await captures.announce(
            captureScopeOf(request),
            request.params.captureRequestId,
          );
          throw answer;
        }
        if (outcome.kind === 'bad_name') {
          reportFailure(
            // The request and the document are in the request's own log line
            // (its URL), so the message names neither.
            new CaptureDocumentNameError(
              'A capture document sent from a sandbox is not named by its SHA-256, so it is not stored',
            ),
          );
          throw new ValidationError(
            `This document's bytes are not named by their SHA-256 (${request.params.sha256}), so it is not stored.`,
          );
        }
        if (outcome.kind === 'ended')
          throw new ConflictError(
            'This capture request has ended, so it takes no more documents.',
          );
        return { stored: true as const };
      },
    );
    return Promise.resolve();
  });

  app.withTypeProvider<ZodTypeProvider>().post(
    '/internal/brand-captures/:captureRequestId/report',
    {
      schema: {
        params: captureParamsSchema,
        body: brandCaptureSandboxReportSchema,
        response: {
          200: captureReportResponseSchema,
          409: captureReportResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await captures.report(
        captureScopeOf(request),
        request.params.captureRequestId,
        request.body,
      );
      return reply.code(outcome.kind === 'lost' ? 409 : 200).send(outcome);
    },
  );
};
