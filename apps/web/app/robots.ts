import type { MetadataRoute } from 'next';

// Leave the app crawlable. A Disallow rule would stop Google from seeing the
// noindex tag, and URLs it already found would stay in the index.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
    },
  };
}
