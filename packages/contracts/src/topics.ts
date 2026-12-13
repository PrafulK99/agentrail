import { z } from 'zod';

import {
  canonicalUuidSchema,
  pageNumberResponseSchema,
  paginatedResponseSchema,
} from './auth-tenancy/common.js';

const topicNameSchema = z.string().trim().min(1).max(200);
const topicDescriptionSchema = z.string().trim().max(1_000);

export const topicParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema, topicId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'TopicParams' });

export const topicSchema = z
  .object({
    id: canonicalUuidSchema,
    name: topicNameSchema,
    description: topicDescriptionSchema.nullable(),
  })
  .strict()
  .meta({ id: 'Topic' });

export const topicCreateRequestSchema = z
  .object({
    name: topicNameSchema,
    description: topicDescriptionSchema.optional(),
  })
  .strict()
  .meta({ id: 'TopicCreateRequest' });

export const topicUpdateRequestSchema = z
  .object({
    name: topicNameSchema.optional(),
    description: topicDescriptionSchema.optional(),
  })
  .strict()
  .superRefine((body, context) => {
    if (Object.keys(body).length === 0) {
      context.addIssue({
        code: 'custom',
        message: 'Provide at least one topic field to change',
      });
    }
  })
  .meta({ id: 'TopicUpdateRequest' });

/**
 * What happens to a topic's scenarios when it is deleted. A topic cannot
 * disappear and leave a live scenario on it, so a topic that still has one is
 * refused unless the request carries one of these. An empty topic accepts
 * either form, or none at all.
 */
export const topicChildrenOutcomeSchema = z
  .discriminatedUnion('action', [
    z
      .object({ action: z.literal('reassign'), toTopicId: canonicalUuidSchema })
      .strict(),
    z.object({ action: z.literal('delete') }).strict(),
  ])
  .meta({ id: 'TopicChildrenOutcome' });

export const topicDeleteRequestSchema = z
  .object({ children: topicChildrenOutcomeSchema.optional() })
  .strict()
  .meta({ id: 'TopicDeleteRequest' });

/** One numbered page of the Topics table, by name, with the topic count. */
export const topicPageSchema = pageNumberResponseSchema(
  topicSchema,
  'TopicPage',
);
export type TopicPage = z.infer<typeof topicPageSchema>;

/** A cursor page of topics: what agents read through `topics_list`. */
export const topicListResponseSchema = paginatedResponseSchema(
  topicSchema,
  'TopicListResponse',
);

export const topicDeletionResponseSchema = z
  .object({
    deletedTopicId: canonicalUuidSchema,
    reassignedScenarios: z.number().int().min(0),
    deletedScenarios: z.number().int().min(0),
  })
  .strict()
  .meta({ id: 'TopicDeletionResponse' });

export type Topic = z.infer<typeof topicSchema>;
export type TopicParams = z.infer<typeof topicParamsSchema>;
export type TopicCreateRequest = z.infer<typeof topicCreateRequestSchema>;
export type TopicUpdateRequest = z.infer<typeof topicUpdateRequestSchema>;
export type TopicChildrenOutcome = z.infer<typeof topicChildrenOutcomeSchema>;
export type TopicDeleteRequest = z.infer<typeof topicDeleteRequestSchema>;
export type TopicListResponse = z.infer<typeof topicListResponseSchema>;
export type TopicDeletionResponse = z.infer<typeof topicDeletionResponseSchema>;
