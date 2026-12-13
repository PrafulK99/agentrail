import { describe, expect, it } from 'vitest';

import {
  browserModule,
  browserSnippet,
  edgeMiddleware,
  edgeWorker,
  firstPartyOrigins,
  serverEndpoint,
} from './install';

const API = 'https://api.dev.agentrail.example/v1/';
const KEY = 'ajp_3fJ9sQ2xLk8mN0pR7tV1wY4zA6bC';

describe('the browser snippet', () => {
  // Fails if someone builds the script's address from the API URL as given
  // (a path or a trailing slash would point every page at no script), or
  // drops the key the collector takes its steps with.
  it('loads the hosted script from the API’s origin, with the public key', () => {
    expect(browserSnippet(API, KEY)).toBe(
      `<script async src="https://api.dev.agentrail.example/agentrail.js" data-key="${KEY}"></script>`,
    );
  });

  // Fails if someone leaves out the site's API origins, or lets a value close
  // the attribute it is written in.
  it('names the site’s API origins, each written safely inside its attribute', () => {
    expect(
      browserSnippet(API, KEY, [
        'https://api.acme.example',
        'https://app.acme.example',
      ]),
    ).toContain(
      'data-first-party="https://api.acme.example,https://app.acme.example"',
    );
    expect(browserSnippet(API, 'a"b<c>&')).toContain(
      'data-key="a&quot;b&lt;c&gt;&amp;"',
    );
  });
});

describe('the site’s API origins', () => {
  // Fails if someone passes a bare host or a path through to the snippet:
  // the script reads each as a URL, and one it cannot read stops it starting
  // on every page.
  it('keeps each full origin once, and names every entry that is not one', () => {
    expect(
      firstPartyOrigins(
        'https://api.acme.example/v1, app.acme.example\nhttps://api.acme.example ftp://files.acme.example',
      ),
    ).toEqual({
      origins: ['https://api.acme.example'],
      invalid: ['app.acme.example', 'ftp://files.acme.example'],
    });
  });
});

describe('the edge example', () => {
  // Fails if someone points the edge at the web app or the browser route,
  // or writes the secret into the code rather than its environment.
  it('sends to the API’s event route, with the secret from the environment', () => {
    const worker = edgeWorker(API, 'docs.acme.example');

    expect(worker).toContain(
      "endpoint: 'https://api.dev.agentrail.example/ingest/events'",
    );
    expect(worker).toContain('secret: env.AGENTRAIL_SECRET');
    expect(worker).toContain('hashKey: env.AGENTRAIL_HASH_KEY');
    expect(worker).toContain("hosts: { 'docs.acme.example': 'query' }");
  });
});

describe('the edge example for Vercel', () => {
  // Fails if someone reads the secret as a Worker does (`env.` is undefined
  // in middleware), points it at another route, or writes an origin address
  // that could be deployed as it is: the site's own would come back through
  // the middleware, and a guessed one that does not resolve would fail
  // every request.
  it('reads the secret from the process and leaves the origin address to the customer', () => {
    const middleware = edgeMiddleware(API, 'docs.acme.example');

    expect(middleware).toContain(
      "endpoint: 'https://api.dev.agentrail.example/ingest/events'",
    );
    expect(middleware).toContain('secret: process.env.AGENTRAIL_SECRET');
    expect(middleware).toContain('hashKey: process.env.AGENTRAIL_HASH_KEY');
    expect(middleware).toContain("hosts: { 'docs.acme.example': 'query' }");
    expect(middleware).toContain("url.hostname = 'YOUR_ORIGIN_HOST'");
    expect(middleware).toContain('Replace YOUR_ORIGIN_HOST');
  });
});

describe('the bundled browser script', () => {
  // Fails if someone points it at the edge's route instead of the browser's,
  // or builds the address from the API URL as given rather than its origin.
  it('sends to the browser route on the API’s origin, with the public key', () => {
    const bundled = browserModule(API, KEY);

    expect(bundled).toContain(
      "collector: 'https://api.dev.agentrail.example/ingest/browser'",
    );
    expect(bundled).toContain(`key: '${KEY}'`);
  });
});

describe('the server endpoint', () => {
  // Fails if someone points the backend SDKs at the edge's or the browser's
  // route (the collector refuses a server's OTLP there), or builds the address
  // from the API URL as given rather than its origin.
  it('is the OTLP route on the API’s origin, which the SDKs add signals to', () => {
    expect(serverEndpoint(API)).toBe(
      'https://api.dev.agentrail.example/ingest/otlp',
    );
  });
});
