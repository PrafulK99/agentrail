import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  agentNamed,
  agentOfClient,
  agentOfClientId,
  agentOfUserAgent,
  operatorOf,
} from '../../src/domain/agent-names.js';

const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';

/**
 * More rows for the table below, each as it was captured, with where: a
 * production request or the vendor's own page for each crawler and fetcher
 * the list names, and for the browsers, libraries and bots that must name
 * none of them (an emulated phone, Telegram's preview writing `TwitterBot`
 * bare).
 */
const LABELLED = (
  JSON.parse(
    readFileSync(
      new URL('../fixtures/user-agents.json', import.meta.url),
      'utf8',
    ),
  ) as {
    readonly userAgent: string;
    readonly expected: readonly [string, string, string | null] | null;
  }[]
).map(({ userAgent, expected }) => [userAgent, expected] as const);

/** What a user agent names, as a reader sees it: name, kind and version. */
const read = (userAgent: string | null) => {
  const named = agentOfUserAgent(userAgent);
  return named === null
    ? null
    : [named.agent.name, named.agent.type, named.version];
};

describe('the names a user agent gives', () => {
  // One row per string, each from a capture or a vendor's page where one
  // exists (the list's own comments). Fails if someone brings back matching
  // words inside other words, types a crawler as an assistant or a library
  // as an agent, stops reading a version, lets an embedded browser no entry
  // lists name the app that hosts it, or stops naming Claude Desktop's; and,
  // by the labelled rows, if a token is listed that a person's browser or a
  // library also writes (`Slack` for Slackbot names Slack's own app), a
  // fetcher is typed a crawler or the other way round (ExaUser and
  // ExaSearchBot), a token beside its sibling is dropped (`ExaUser-Images`,
  // `Baiduspider-image+`), a token is listed other than as it is sent
  // (`coccocbot` for `coccocbot-web`), or Twitterbot is matched without its
  // version (Telegram's preview names it bare).
  it.each([
    // Whole tokens only: a name inside another names nothing.
    ['not-codex-client/1.0', null],
    ['precursor-sync/1.0', null],
    ['my-app (built with cursor)', null],
    ['OpenAI/Python 1.52.0', null],
    ['my-codex-mcp-client-wrapper/2.0', null],
    ['not-claude-code/1.0', null],
    ['Mozilla/5.0 (compatible; NotGPTBot/1.0)', null],
    // Harnesses, with the version their token carries.
    ['claude-code/2.1.318 (sdk-cli)', ['Claude Code', 'harness', '2.1.318']],
    [
      'claude-cli/2.1.283 (external, sdk-cli)',
      ['Claude Code', 'harness', '2.1.283'],
    ],
    ['codex-mcp-client/0.166.0', ['Codex', 'harness', '0.166.0']],
    [
      'CODEX-MCP-CLIENT/0.167.0-alpha.3.2',
      ['Codex', 'harness', '0.167.0-alpha.3.2'],
    ],
    // The harness that made a fetch outranks the fetcher it went out as.
    [
      'Claude-User (claude-code/2.1.283; +https://support.anthropic.com/)',
      ['Claude Code', 'harness', '2.1.283'],
    ],
    // A fetcher, read past a comment the agent closed too early.
    [
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
      ['ChatGPT', 'fetcher', '1.0'],
    ],
    // Crawlers are crawlers, never the assistant of their operator.
    [
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)',
      ['GPTBot', 'crawler', '1.1'],
    ],
    [
      'Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)',
      ['OAI-SearchBot', 'crawler', '1.0'],
    ],
    [
      'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      ['Googlebot', 'crawler', '2.1'],
    ],
    [
      'Mozilla/5.0 (Linux; Android 6.0.1) Mobile Safari/537.36 (compatible; GoogleOther)',
      ['GoogleOther', 'crawler', null],
    ],
    // Claude Desktop's built-in browser declares the app, as recorded in
    // production; another app's embedded browser names nothing.
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Claude/5.11492.5 Chrome/156.0.8078.75 Safari/537.36',
      ['Claude Desktop', 'harness', '5.11492.5'],
    ],
    [
      `${CHROME.replace('Chrome/', 'Cursor/3.29.15 Chrome/')} Electron/43.8.4`,
      null,
    ],
    [CHROME, null],
    // A product named in words, its version on the last.
    ['Visual Studio Code/1.146.0', ['VS Code', 'harness', '1.146.0']],
    ['goose/1.59.1', ['Goose', 'harness', '1.59.1']],
    [
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-Agent/1.0) Chrome/154.0.0.0 Safari/537.36',
      ['Claude Agent', 'harness', '1.0'],
    ],
    // A bare token inside a comment, as ByteDance and Google write theirs.
    [
      'Mozilla/5.0 (compatible; Bytespider; https://zhanzhang.toutiao.com/) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.0.0 Safari/537.36',
      ['Bytespider', 'crawler', null],
    ],
    [
      'Mozilla/5.0 (compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)',
      ['Perplexity', 'fetcher', '1.0'],
    ],
    // Search APIs' fetchers, as production saw them. Exa's token has no
    // hyphen, and each fetches for its caller, so neither is a crawler as
    // its operator's ShapBot and ExaSearchBot are.
    [
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; Shap-User/0.1.0',
      ['Parallel', 'fetcher', '0.1.0'],
    ],
    [
      'Mozilla/5.0 (compatible; ExaUser/1.0; +https://exauser.crawler.exa.ai)',
      ['Exa', 'fetcher', '1.0'],
    ],
    // Libraries and CLIs are named, as what they are.
    ['curl/8.7.1', ['curl', 'library', '8.7.1']],
    ['node', ['Node.js client', 'library', null]],
    ['python-httpx/0.28.1', ['Python client', 'library', '0.28.1']],
    ['Python/3.12 aiohttp/3.10.5', ['Python client', 'library', '3.10.5']],
    ['GitHub CLI 2.40.0', ['GitHub CLI', 'cli', '2.40.0']],
    [
      'kubectl/v1.28.2 (darwin/arm64) kubernetes/89a4ea3',
      ['kubectl', 'cli', 'v1.28.2'],
    ],
    ['Stripe/v1 stripe-cli/v1.19.0', ['Stripe CLI', 'cli', 'v1.19.0']],
    // Nothing to read, or too much, or a Cyrillic look-alike letter, names nothing.
    ['', null],
    [`${'a'.repeat(1_100)} codex-mcp-client/0.166.0`, null],
    ['сodex-mcp-client/0.166.0', null],
    // People's browsers, written in each one's format: no token a bot is
    // listed by, in-app, embedded and headless ones included (agents drive
    // headless browsers, so the user agent alone never makes one a bot).
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0',
      null,
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
      null,
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
      null,
    ],
    [
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Mobile Safari/537.36',
      null,
    ],
    [
      'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36',
      null,
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 YaBrowser/25.10.0.0 Safari/537.36',
      null,
    ],
    [
      'Mozilla/5.0 (Linux; Android 13; V2227A) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 baiduboxapp/13.50.0.10',
      null,
    ],
    [
      'Mozilla/5.0 (Linux; Android 12; NOH-AN00; HMSCore 6.13.0.302) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.5735.196 HuaweiBrowser/15.0.4.312 Mobile Safari/537.36',
      null,
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 coc_coc_browser/150.0.0',
      null,
    ],
    [
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/156.0.0.0 Safari/537.36',
      null,
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22G86 [FBAN/FBIOS;FBAV/530.0.0.43.109;FBBV/735000000;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/18.6;FBSS/3;FBCR/;FBID/phone;FBLC/en_US;FBOP/80]',
      null,
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22G86 Instagram 400.0.0.27.80 (iPhone15,2; iOS 18_6; en_US; en; scale=3.00; 1179x2556; 790000000)',
      null,
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22G86 [LinkedInApp]/9.31.3880',
      null,
    ],
    [
      'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/136.0.0.0 Mobile Safari/537.36 musical_ly_2024100030 BytedanceWebview/d8a21c6',
      null,
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50(0x18003237) NetType/WIFI Language/zh_CN',
      null,
    ],
    [
      'Mozilla/5.0 (Linux; Android 13; Pixel 4a (5G) Build/TQ2A.230505.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/112.0.5615.136 Mobile Safari/537.36 GoogleApp/14.16.27.29.arm64',
      null,
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Slack/4.46.101 Chrome/138.0.7204.251 Electron/37.6.0 Safari/537.36 AppleWebKit/537.36 (KHTML, like Gecko) Sonic Slack_SSB/4.46.101',
      null,
    ],
    // Libraries the list does not hold name nothing.
    ['okhttp/4.12.0', null],
    ['Wget/1.25.0', null],
    // Look-alikes of the crawlers' and fetchers' tokens name nothing.
    ['Mozilla/5.0 (compatible; NotShapBot/1.0)', null],
    ['Mozilla/5.0 (compatible; bingbotx/1.0)', null],
    ['my-linkedinbot-proxy/1.0', null],
    ['Mozilla/5.0 (compatible; Exa-User/1.0)', null],
    ...LABELLED,
  ] as const)('reads %j as %j', (userAgent, expected) => {
    expect(read(userAgent)).toEqual(expected);
  });
});

describe('the names an MCP client and an OAuth client give', () => {
  // Fails if someone matches a client's own name by its words, or an OAuth
  // client id by anything but the host and path its operator registers.
  it.each([
    ['codex-mcp-client', 'Codex'],
    ['Claude-Code', 'Claude Code'],
    ['claude-ai', 'Claude'],
    ['Anthropic', 'Claude'],
    ['ChatGPT-User', 'ChatGPT'],
    ['gemini-cli-mcp-client', 'Gemini CLI'],
    ['Visual Studio Code - Insiders', 'VS Code'],
    ['codex', 'Codex'],
    ['openclaw-bundle-mcp', 'OpenClaw'],
    ['openclaw-node-host', 'OpenClaw'],
    ['hermes-agent', 'Hermes Agent'],
    ['Alexa+ MCP Client', 'Alexa+'],
    ['my-codex', null],
    ['my-codex-mcp-client', null],
    [null, null],
  ] as const)('reads the MCP client %j as %j', (client, name) => {
    expect(agentOfClient(client)?.name ?? null).toBe(name);
  });

  it.each([
    ['https://chatgpt.com/oauth/codex/BX7tHb-89K8_/client.json', 'Codex'],
    ['https://attacker.example/oauth/codex/client.json', null],
    ['https://chatgpt.com.attacker.example/oauth/codex/x', null],
    ['http://chatgpt.com/oauth/codex/x', null],
    ['client_01KABCDEF', null],
  ] as const)('reads the OAuth client id %j as %j', (clientId, name) => {
    expect(agentOfClientId(clientId)?.name ?? null).toBe(name);
  });

  // Fails if a library or a CLI is ever taken for an agent: `curl` from
  // inside a harness declares no harness.
  it('names an agent by its client first, and never a program', () => {
    expect(agentNamed('codex-mcp-client', 'curl/8.7.1')?.agent.name).toBe(
      'Codex',
    );
    expect(agentNamed(null, 'curl/8.7.1')).toBeNull();
    expect(agentNamed(null, 'GitHub CLI 2.40.0')).toBeNull();
  });
});

describe('the hosts a verified signature names', () => {
  // Fails if someone drops a personal agent's key host (a signed Muse, Manus
  // or Grok Bot request would be shown by its raw host), or widens a row to
  // an operator's apex or a word in the host: ShapBot's and ExaSearchBot's
  // keys are their crawlers', which do nobody's task, and must never be
  // named as the fetchers beside them.
  it.each([
    ['https://muse.ai', 'Muse'],
    ['https://api.manus.im', 'Manus'],
    ['https://cursorusercontent.com', 'Cursor'],
    ['https://agent.bot.goog', 'Google Agent'],
    ['https://shap-user.parallel.ai', 'Parallel'],
    ['https://exauser.crawler.exa.ai', 'Exa'],
    ['https://shapbot.parallel.ai', null],
    ['https://parallel.ai', null],
    ['https://crawler.exa.ai', null],
    ['https://images.crawler.exa.ai', null],
    ['https://exa.ai', null],
    ['https://api.manus.im.example.com', null],
    ['https://notmuse.ai.example.com', null],
  ] as const)('names the signer %j as %j', (agent, name) => {
    expect(operatorOf(agent)).toBe(name);
  });

  // Fails if `signerOf` falls back to subdomain matching on hosts marked `exact`.
  it.each([
    'muse.ai',
    'api.manus.im',
    'cursorusercontent.com',
    'shap-user.parallel.ai',
    'exauser.crawler.exa.ai',
  ] as const)(
    'does not match a descendant subdomain of exact signer %s',
    (host) => {
      expect(operatorOf(`https://crawler.${host}`)).toBeNull();
    },
  );
});
