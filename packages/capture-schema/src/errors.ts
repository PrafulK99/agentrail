/** A marker asked of the codec that it cannot encode or decode. */
export class InvalidMarkerInputError extends Error {
  override readonly name = 'InvalidMarkerInputError';
}
