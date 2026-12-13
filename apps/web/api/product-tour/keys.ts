export const productTourContextKey = ['product-tour', 'context'] as const;

export const tourProgressKey = (userId: string | undefined) =>
  ['product-tour', 'progress', userId] as const;
