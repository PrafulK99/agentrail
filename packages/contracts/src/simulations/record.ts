import { z } from 'zod';

import { simulationArtifactKindSchema } from './closed-values.js';

/**
 * The parts of an attempt's record the runner reports on: one per artifact
 * kind, so one closed set names both the files and their completeness. The
 * simulated user's files are the API's part, written as the persona answers,
 * and are not in the runner's report.
 */
export const recordPartSchema = simulationArtifactKindSchema.exclude([
  'simulated_user',
]);

/**
 * How much of one part was stored. An incomplete part carries the sentence
 * the customer reads about it, as the run's evidence flag carried its note.
 */
export const partStateSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('complete') }).strict(),
  z
    .object({ state: z.literal('incomplete'), note: z.string().min(1) })
    .strict(),
  z.object({ state: z.literal('not_applicable') }).strict(),
]);

/** Every part the runner reports, each with its state. */
export const recordPartsSchema = z.record(recordPartSchema, partStateSchema);

export type RecordPart = z.infer<typeof recordPartSchema>;
export type PartState = z.infer<typeof partStateSchema>;
export type RecordParts = z.infer<typeof recordPartsSchema>;
