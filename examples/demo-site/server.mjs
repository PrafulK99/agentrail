// A small synthetic product site to try `agentrail check` on: a homepage,
// docs, llms.txt, robots.txt, a sitemap, an OpenAPI description, a JSON API
// and a minimal MCP server. Everything is made up (example.com style); no
// dependency beyond Node.
//
//   node examples/demo-site/server.mjs [port]      (default 4321)
//   npx agentrail-cli check http://127.0.0.1:4321
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? process.env.PORT ?? 4321);
const host = process.env.HOST ?? '127.0.0.1';
const origin = `http://${host}:${String(port)}`;

const layout = (title, description, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<meta name="description" content="${description}">
<link rel="alternate" type="text/markdown" href="/llms.txt">
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'Organization',
  name: 'Example Widgets',
  url: `${origin}/`,
  description: 'An API for ordering widgets.',
})}</script>
</head>
<body>
<header><nav><a href="/">Home</a> <a href="/docs">Docs</a> <a href="/docs/quickstart">Quickstart</a> <a href="/pricing">Pricing</a></nav></header>
<main>${body}</main>
</body>
</html>`;

const pages = {
  '/': layout(
    'Example Widgets: order widgets with one API call',
    'Example Widgets is an API for ordering widgets, with docs, an OpenAPI description and an MCP server for agents.',
    `<h1>Example Widgets</h1>
<p>Order widgets from your code with one API call. Read the <a href="/docs/quickstart">quickstart</a>, browse the <a href="/openapi.json">OpenAPI description</a>, or connect an agent to our MCP server.</p>
<p>${'Widgets ship in two days, and every order can be tracked from the API. '.repeat(8)}</p>`,
  ),
  '/docs': layout(
    'Docs · Example Widgets',
    'Guides and reference for the Example Widgets API.',
    `<h1>Documentation</h1>
<ul><li><a href="/docs/quickstart">Quickstart</a></li><li><a href="/openapi.json">API reference (OpenAPI)</a></li></ul>
<p>${'Every endpoint takes and returns JSON, and errors are JSON too. '.repeat(8)}</p>`,
  ),
  '/docs/quickstart': layout(
    'Quickstart · Example Widgets',
    'Create your first widget order in five minutes.',
    `<h1>Quickstart</h1>
<pre><code>curl ${origin}/api/widgets</code></pre>
<p>${'List widgets, then POST an order with the widget id and a quantity. '.repeat(8)}</p>`,
  ),
  '/pricing': layout(
    'Pricing · Example Widgets',
    'Pay per widget ordered; the API itself is free.',
    `<h1>Pricing</h1><p>The API is free. Each widget costs 2 USD.</p>`,
  ),
};

const llms = `# Example Widgets

> An API for ordering widgets, with docs, an OpenAPI description and an MCP server.

Use it when a user wants to list widgets or order one.

## Docs

- [Quickstart](${origin}/docs/quickstart): create a first order
- [API reference](${origin}/openapi.json): every endpoint, as OpenAPI 3.1
- [Pricing](${origin}/pricing): what an order costs
`;

const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'Example Widgets API',
    version: '1.0.0',
    description: 'List widgets and order them.',
  },
  servers: [{ url: `${origin}/api` }],
  paths: {
    '/widgets': {
      get: {
        operationId: 'listWidgets',
        summary: 'List widgets',
        parameters: [
          {
            name: 'cursor',
            in: 'query',
            required: false,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: {
            description: 'A page of widgets',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    data: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/Widget' },
                    },
                    next_cursor: { type: ['string', 'null'] },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Widget: {
        type: 'object',
        properties: { id: { type: 'string' }, name: { type: 'string' } },
        required: ['id', 'name'],
      },
    },
  },
};

const tools = [
  {
    name: 'list_widgets',
    title: 'List widgets',
    description: 'List the widgets that can be ordered, one page at a time.',
    inputSchema: {
      type: 'object',
      properties: {
        cursor: { type: 'string', description: 'Where the page starts.' },
      },
    },
    annotations: { readOnlyHint: true },
  },
];

function json(response, status, body, headers = {}) {
  response.writeHead(status, {
    'content-type': 'application/json',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function mcp(request, response) {
  if (request.method !== 'POST') {
    response.writeHead(405, { allow: 'POST' });
    response.end();
    return;
  }
  let body = '';
  request.on('data', (chunk) => {
    body += chunk;
  });
  request.on('end', () => {
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      json(response, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });
      return;
    }
    if (message.id === undefined) {
      response.writeHead(202);
      response.end();
      return;
    }
    const reply = (result) =>
      json(response, 200, { jsonrpc: '2.0', id: message.id, result });
    switch (message.method) {
      case 'initialize':
        reply({
          protocolVersion: message.params?.protocolVersion ?? '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'example-widgets', version: '1.0.0' },
        });
        return;
      case 'tools/list':
        reply({ tools });
        return;
      case 'ping':
        reply({});
        return;
      default:
        json(response, 200, {
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: 'Method not found' },
        });
    }
  });
}

const server = createServer((request, response) => {
  const path = new URL(request.url ?? '/', origin).pathname;
  if (path === '/mcp') return mcp(request, response);
  if (path in pages) {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(pages[path]);
    return;
  }
  switch (path) {
    case '/robots.txt':
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end(
        `User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nAllow: /docs/\n\nSitemap: ${origin}/sitemap.xml\n`,
      );
      return;
    case '/llms.txt':
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      response.end(llms);
      return;
    case '/sitemap.xml':
      response.writeHead(200, { 'content-type': 'application/xml' });
      response.end(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Object.keys(
          pages,
        )
          .map((page) => `<url><loc>${origin}${page}</loc></url>`)
          .join('')}</urlset>\n`,
      );
      return;
    case '/openapi.json':
      json(response, 200, openapi);
      return;
    case '/api/widgets':
      json(response, 200, {
        data: [
          { id: 'w_1', name: 'Small widget' },
          { id: 'w_2', name: 'Large widget' },
        ],
        next_cursor: null,
      });
      return;
    default:
      if (path.startsWith('/api/')) {
        json(response, 404, {
          error: { code: 'not_found', message: `No route ${path}` },
        });
        return;
      }
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end(`Not found: ${path}. Start at ${origin}/docs or /llms.txt.`);
  }
});

server.listen(port, host, () => {
  process.stdout.write(`Example Widgets demo site on ${origin}\n`);
});
