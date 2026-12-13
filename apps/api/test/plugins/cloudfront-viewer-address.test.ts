import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { installCloudFrontViewerAddress } from '../../src/plugins/cloudfront-viewer-address.js';

const SECRET = 'origin-secret-for-tests-0123456789';
const JA4 = 't13d1516h2_8daaf6152771_02713d6af862';
const VIEWER = {
  'cloudfront-viewer-ja4-fingerprint': JA4,
  'cloudfront-viewer-asn': '16509',
  'cloudfront-viewer-country': 'DE',
};
const UNTRUSTED = { ja4: null, asn: null, country: null };

function appWith(secret: string | undefined) {
  const app = Fastify();
  installCloudFrontViewerAddress(app, secret);
  app.get('/probe', (request) => ({
    ja4: request.cloudFrontJa4 ?? null,
    asn: request.cloudFrontAsn ?? null,
    country: request.cloudFrontCountry ?? null,
  }));
  return app;
}

describe('installCloudFrontViewerAddress', () => {
  let app: ReturnType<typeof appWith> | undefined;
  afterEach(async () => {
    await app?.close();
  });

  // Fails if someone reads the JA4, ASN or country header outside the origin
  // check, so any caller could claim a browser's TLS fingerprint or network.
  it('trusts the viewer headers only behind a matching X-Argus-Origin-Verify', async () => {
    app = appWith(SECRET);
    const verified = await app.inject({
      url: '/probe',
      headers: { 'x-argus-origin-verify': SECRET, ...VIEWER },
    });
    expect(verified.json()).toEqual({ ja4: JA4, asn: 16509, country: 'DE' });

    const wrong = await app.inject({
      url: '/probe',
      headers: {
        'x-argus-origin-verify': `${SECRET.slice(0, -1)}x`,
        ...VIEWER,
      },
    });
    expect(wrong.json()).toEqual(UNTRUSTED);

    const absent = await app.inject({ url: '/probe', headers: VIEWER });
    expect(absent.json()).toEqual(UNTRUSTED);
  });

  it('never trusts the viewer headers where no origin secret is configured', async () => {
    app = appWith(undefined);
    const response = await app.inject({
      url: '/probe',
      headers: { 'x-argus-origin-verify': SECRET, ...VIEWER },
    });
    expect(response.json()).toEqual(UNTRUSTED);
  });
});
