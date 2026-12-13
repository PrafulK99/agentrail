/**
 * A project's public addresses, all under the feedback hostname's origin: the
 * hosted page and its text version, the card, the report schema and the
 * collection endpoint, each a route in routes.ts.
 */
export function feedbackAddresses(publicUrl: string, slug: string) {
  const encoded = encodeURIComponent(slug);
  const card = `${publicUrl}/v1/feedback/${encoded}`;
  return {
    pageUrl: `${publicUrl}/p/${encoded}`,
    textUrl: `${publicUrl}/p/${encoded}.md`,
    cardUrl: card,
    reportSchemaUrl: `${card}/schema`,
    collectionUrl: `${card}/reports`,
  };
}
