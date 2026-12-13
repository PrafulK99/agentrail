import type { Readable } from 'node:stream';
import type { BlobBackendError } from '@agentrail/blob-storage';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { ConflictError, ValidationError } from '../../../errors/index.js';
import type { AttemptService } from './attempt-service.js';
import { storageRefusedCode } from './attempt-record-store.js';
import { attemptScopeOf, attemptTokenCheck } from './attempt-token-check.js';
import {
  attemptParamsSchema,
  attemptRecordHeadersSchema,
  attemptRecordParamsSchema,
  attemptStoredResponseSchema,
} from './schema.js';

export interface AttemptInternalRoutesOptions {
  readonly attempts: AttemptService;
  /** Logged and sent to Sentry: only a person can fix what these name. */
  readonly reportFailure: (error: Error) => void;
}

/**
 * The image and the API disagree on the report's shape (an image older than
 * the API's schema, say): the report is refused with what was wrong, and the
 * attempt ends at its time.
 */
export class AttemptReportShapeError extends Error {
  override readonly name = 'AttemptReportShapeError';
}

/**
 * The image and the API disagree on the usage's shape: it is refused with
 * what was wrong, and the attempt's spend is not recorded.
 */
export class AttemptUsageShapeError extends Error {
  override readonly name = 'AttemptUsageShapeError';
}

/**
 * The API's check of a report found what the recorder's same check did not:
 * the record or the image does not match. The attempt ended as ours.
 */
export class AttemptReportMismatchError extends Error {
  override readonly name = 'AttemptReportMismatchError';
}

/**
 * Storage refused an attempt's record for good (`isStorageRefusal`): S3's
 * words are the cause. The attempt ended as ours; only a person can fix the
 * bucket or its permissions.
 */
export class AttemptRecordStorageError extends Error {
  override readonly name = 'AttemptRecordStorageError';
}

/**
 * The recorder stops on a 409 and tries a 5xx again, so a refusal no retry
 * can pass is reported here, once, and answered as an ended attempt.
 */
function storageRefused(
  reportFailure: (error: Error) => void,
  error: BlobBackendError,
): ConflictError {
  // S3's request id stays on the cause, out of the title, so one refusal
  // groups as one issue.
  reportFailure(
    new AttemptRecordStorageError(
      `Storing or reading the attempt's record failed: S3 ${error.operation} answered ${storageRefusedCode(error)}`,
      { cause: error },
    ),
  );
  return new ConflictError(
    'This attempt has ended because its record could not be stored, so it takes no more.',
  );
}

/**
 * What an attempt's sandbox sends, from outside our network: each masked
 * record file, then the report. The attempt
 * token is checked on `onRequest`, before any body is read
 * (`attempt-token-check.ts`).
 *
 * A record file is streamed into the store as it arrives, never parsed: the
 * upload route sits in its own plugin with one parser that hands the raw
 * stream on for every content type, so a `session/*.json` file keeps its
 * bytes and digest, and no other route's parsing changes. Fastify applies no
 * body limit to a parser that collects nothing (`content-type-parser.js`):
 * the record has no ceiling of our own, and the load balancer's is
 * the only one.
 */
export const attemptInternalRoutes: FastifyPluginAsync<
  AttemptInternalRoutesOptions
> = async (app, { attempts, reportFailure }) => {
  app.addHook('onRequest', attemptTokenCheck(attempts.tokenSecret));
  const typed = app.withTypeProvider<ZodTypeProvider>();

  await app.register((uploads) => {
    uploads.removeAllContentTypeParsers();
    uploads.addContentTypeParser('*', (_request, payload, done) => {
      done(null, payload);
    });
    uploads.withTypeProvider<ZodTypeProvider>().put(
      '/internal/brand-attempts/:attemptId/record/*',
      {
        schema: {
          params: attemptRecordParamsSchema,
          headers: attemptRecordHeadersSchema,
          response: { 200: attemptStoredResponseSchema },
        },
      },
      async (request) => {
        const outcome = await attempts.storeRecordFile(
          attemptScopeOf(request),
          request.params.attemptId,
          {
            name: request.params['*'],
            body: request.body as Readable,
            sha256: request.headers['x-argus-sha256'],
            byteCount: request.headers['content-length'],
            mediaType: request.headers['content-type'],
          },
        );
        switch (outcome.kind) {
          case 'bad_name':
            throw new ValidationError(
              `${request.params['*']} is not a part of an attempt's record.`,
            );
          case 'ended':
            throw new ConflictError(
              'This attempt has ended, so it takes no more files.',
            );
          case 'conflict':
            throw new ConflictError(
              `${request.params['*']} is already stored with other bytes.`,
            );
          case 'storage_refused':
            throw storageRefused(reportFailure, outcome.error);
          case 'stored':
            return { stored: true as const };
        }
      },
    );
    return Promise.resolve();
  });

  // What the agent spent, sent as soon as it ends: taken after the attempt
  // has ended too, so an attempt cancelled, overdue or refused storage keeps
  // its spend.
  typed.post(
    '/internal/brand-attempts/:attemptId/usage',
    {
      schema: {
        params: attemptParamsSchema,
        body: z.unknown(),
        response: { 200: attemptStoredResponseSchema },
      },
    },
    async (request) => {
      const outcome = await attempts.recordUsage(
        attemptScopeOf(request),
        request.params.attemptId,
        request.body,
      );
      if (outcome.kind === 'invalid') {
        reportFailure(
          new AttemptUsageShapeError(
            `The attempt's usage was refused: ${outcome.problems}`,
          ),
        );
        throw new ValidationError(
          `The usage is not an attempt's usage shape: ${outcome.problems.replaceAll('\n', ' ')}.`,
        );
      }
      return { stored: true as const };
    },
  );

  typed.post(
    '/internal/brand-attempts/:attemptId/report',
    {
      schema: {
        params: attemptParamsSchema,
        body: z.unknown(),
        response: { 200: attemptStoredResponseSchema },
      },
    },
    async (request) => {
      const outcome = await attempts.report(
        attemptScopeOf(request),
        request.params.attemptId,
        request.body,
      );
      if (outcome.kind === 'invalid') {
        reportFailure(
          new AttemptReportShapeError(
            `The attempt's report was refused: ${outcome.problems}`,
          ),
        );
        throw new ValidationError(
          `The report is not this attempt's report shape: ${outcome.problems.replaceAll('\n', ' ')}.`,
        );
      }
      if (outcome.kind === 'ended')
        throw new ConflictError(
          'This attempt has ended with another report, so it takes no more.',
        );
      if (outcome.kind === 'storage_refused')
        throw storageRefused(reportFailure, outcome.error);
      if (outcome.kind === 'mismatch')
        reportFailure(
          new AttemptReportMismatchError(
            `The attempt's report failed the API's check: ${outcome.problems.join('; ')}`,
          ),
        );
      return { stored: true as const };
    },
  );
};
