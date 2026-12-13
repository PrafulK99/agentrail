/**
 * The agents, crawlers, CLIs and libraries a caller may name itself as, each
 * with the exact tokens it answers to and where each token was seen: a
 * vendor's own page, a request seen in live traffic, or a run recorded in
 * this repository. No entry is added on a guess. The list is ours because no
 * maintained package fits: `mcp-client-capabilities` (Apify's index, cited
 * below) lists MCP clients by `clientInfo` name with no kind, user agent or
 * operator, and `crawler-user-agents` gives regexes with one `ai-crawler` tag
 * for both a crawler and an assistant fetching a page for a person, and no
 * MCP client. `isbot` still answers whether a browser-shaped user agent is a
 * crawler's (`declared-crawler.ts`), for agent-tools analytics and for a
 * journey's crawler the list does not name. `agent-names.ts` reads it.
 *
 * Bump `CLASSIFIER_VERSION` in `agent-tool-analytics/classify.ts` whenever an
 * entry changes: agent-tools rows keep the version that classed them.
 */

export const AGENT_TYPES = [
  /** An agent product that makes the calls: Claude Code, Codex. */
  'harness',
  /** An assistant a person talks to, whose connectors call servers: ChatGPT, Claude. */
  'assistant',
  /**
   * What an assistant fetches a page with when a person asks it to, or a
   * search API when its caller does.
   */
  'fetcher',
  /**
   * A program that reads the web for no one's task on the page: for an index
   * or a training set, or to check, preview or deliver to a page for its
   * operator's own service (an ad check, a shared link's preview).
   */
  'crawler',
  /** A vendor's command-line tool. */
  'cli',
  /** An HTTP library, which anyone may run. */
  'library',
] as const;
export type AgentType = (typeof AGENT_TYPES)[number];

export interface KnownAgent {
  /** What a reader is shown. */
  readonly name: string;
  readonly type: AgentType;
  /** The company that runs it, where known. */
  readonly operator: string | null;
  /**
   * Its product tokens in a user agent, matched whole and without case:
   * `name` alone, `name/` where it must carry a version, or words naming one
   * product, its version the word after them (`github cli`).
   */
  readonly userAgent: readonly string[];
  /** Its MCP `clientInfo` names, matched whole and without case. */
  readonly clients: readonly string[];
  /** Its OAuth client metadata URLs: an HTTPS host and the path its ids begin with. */
  readonly clientIds: readonly string[];
  /**
   * Whether it is an app whose own browser opened the page, which its agent
   * or the person may drive: it names the app, and the harness, but says
   * nothing of whose hand was on it, so a person's own signs outrank it.
   */
  readonly browserApp: boolean;
}

const entry = (
  name: string,
  type: AgentType,
  operator: string | null,
  names: Partial<
    Pick<KnownAgent, 'userAgent' | 'clients' | 'clientIds' | 'browserApp'>
  >,
): KnownAgent => ({
  name,
  type,
  operator,
  userAgent: names.userAgent ?? [],
  clients: names.clients ?? [],
  clientIds: names.clientIds ?? [],
  browserApp: names.browserApp ?? false,
});

export const KNOWN_AGENTS: readonly KnownAgent[] = [
  // Harnesses: agent products that make the calls. Source code is cited at
  // the release tag read; a client named only in another vendor's capture is
  // marked so.
  /*
   * `claude-code` as `clientInfo` and `claude-code/2.1.318 (sdk-cli)` on 620
   * MCP POSTs in 73 recorded lab runs
   * (2026-11); Anthropic lists `claude-code` among the names
   * its clients send (https://claude.com/docs/connectors/building/testing).
   * `claude-code/2.1.283` and `claude-cli/2.1.283 (external, sdk-cli)` are
   * its calls to Anthropic's own API in the runner's records
   * (apps/api/test/fixtures/agent-journeys/payflow-understand.json);
   * `Claude-User (claude-code/2.1.283; +https://support.anthropic.com/)` is
   * its web fetch tool there, named for the harness by rank.
   */
  entry('Claude Code', 'harness', 'Anthropic', {
    userAgent: ['claude-code/', 'claude-cli/'],
    clients: ['claude-code'],
  }),
  /*
   * `Implementation::new("codex-mcp-client", …)` and
   * `concat!("codex-mcp-client/", env!("CARGO_PKG_VERSION"))`, openai/codex
   * rust-v0.169.0 codex-rs/codex-mcp/src/rmcp_client.rs and
   * rmcp-client/src/utils.rs. Versions 0.166.0 to 0.169.0 connect with a client
   * metadata URL under `https://chatgpt.com/oauth/codex/`; the client also
   * names itself `codex` / `Codex`.
   */
  entry('Codex', 'harness', 'OpenAI', {
    userAgent: ['codex-mcp-client/'],
    clients: ['codex-mcp-client', 'codex'],
    clientIds: ['https://chatgpt.com/oauth/codex/'],
  }),
  /* `name: 'gemini-cli-mcp-client'`, google-gemini/gemini-cli v0.68.0 packages/core/src/tools/mcp-client.ts; it sets no user agent. */
  entry('Gemini CLI', 'harness', 'Google', {
    clients: ['gemini-cli-mcp-client'],
  }),
  /*
   * `goose-cli` and `goose-desktop`, and `concat!("goose/", …)`,
   * aaif-goose/goose v1.59.1 crates/goose/src/agents/services.rs and
   * extension_manager/streamable_http.rs.
   */
  entry('Goose', 'harness', 'AAIF', {
    userAgent: ['goose/'],
    clients: ['goose-cli', 'goose-desktop'],
  }),
  /*
   * `name: productService.nameLong` and a user agent of
   * `${nameLong}/${version}`, microsoft/vscode 1.146.0
   * src/vs/workbench/contrib/mcp/common/mcpServerRequestHandler.ts and
   * src/vs/workbench/api/common/extHostMcp.ts; GitHub Copilot's agent mode is
   * this client.
   */
  entry('VS Code', 'harness', 'Microsoft', {
    userAgent: [
      'visual studio code/',
      'visual studio code - insiders/',
      'code - oss/',
    ],
    clients: [
      'Visual Studio Code',
      'Visual Studio Code - Insiders',
      'Code - OSS',
    ],
  }),
  /* `name: "Zed"` and `"Zed/{} ({}; {})"`, zed-industries/zed v1.28.1 crates/context_server/src/context_server.rs and crates/zed/src/main.rs. */
  entry('Zed', 'harness', 'Zed Industries', {
    userAgent: ['zed/'],
    clients: ['Zed'],
  }),
  /* `name: "Cline"`, cline/cline apps/vscode/src/services/mcp/McpHub.ts at 72b3d71. */
  entry('Cline', 'harness', 'Cline', { clients: ['Cline'] }),
  /* `continue-client` and `continue-cli-client`, continuedev/continue core/context/mcp/MCPConnection.ts and extensions/cli/src/services/MCPService.ts at 5522c6f. */
  entry('Continue', 'harness', 'Continue', {
    clients: ['continue-client', 'continue-cli-client'],
  }),
  /* `name: "Roo Code"`, RooCodeInc/Roo-Code src/services/mcp/McpHub.ts at b867ec9. */
  entry('Roo Code', 'harness', 'Roo Code', { clients: ['Roo Code'] }),
  /* `{ name: "opencode", … }`, anomalyco/opencode packages/core/src/mcp/client.ts at 38bd737. */
  entry('OpenCode', 'harness', 'Anomaly', { clients: ['opencode'] }),
  /*
   * `name: "openclaw"`, as the OpenClaw client names itself over MCP; its
   * bundled MCP runtime and node host name themselves `openclaw-bundle-mcp`
   * and `openclaw-node-host`, openclaw/openclaw src/agents/
   * agent-bundle-mcp-runtime.ts at f4b83a3ff6da.
   */
  entry('OpenClaw', 'harness', 'OpenClaw', {
    clients: ['openclaw', 'openclaw-bundle-mcp', 'openclaw-node-host'],
  }),
  /* `hermes-agent` as `clientInfo`, NousResearch/hermes-agent tools/mcp/connection.py at 1ff481fcaad0. */
  entry('Hermes Agent', 'harness', 'Nous Research', {
    clients: ['hermes-agent'],
  }),
  /*
   * Closed source: the names Alpic's server logs saw, as Apify's
   * mcp-client-capabilities index publishes them (src/mcp_client_capabilities/
   * mcp-clients.json at 2b28e97), a secondary capture; `cursor-agent` is the
   * name the Cursor CLI agent sends.
   */
  entry('Cursor', 'harness', 'Anysphere', {
    clients: ['cursor-vscode', 'cursor-agent'],
  }),
  /* Antigravity agent harness. */
  entry('Antigravity', 'harness', 'Google', {
    userAgent: ['antigravity/'],
    clients: ['antigravity'],
  }),
  entry('Windsurf', 'harness', 'Cognition', {
    clients: ['Windsurf', 'windsurf-client'],
  }),
  entry('Amp', 'harness', 'Amp', { clients: ['amp-mcp-client'] }),
  entry('GitHub Copilot CLI', 'harness', 'GitHub', {
    clients: ['github-copilot-developer'],
  }),
  /*
   * Hosted browsers that act on a person's request: Anthropic's `Claude-Agent`
   * (https://support.claude.com/en/articles/18234133) and Google's
   * `Google-Agent` (https://developers.google.com/crawling/docs/
   * crawlers-fetchers/google-user-triggered-fetchers).
   */
  entry('Claude Agent', 'harness', 'Anthropic', {
    userAgent: ['Claude-Agent'],
  }),
  /*
   * Claude Desktop's built-in browser, which Claude drives for a person: its
   * app's token in a Chrome user agent, `… (KHTML, like Gecko)
   * Claude/5.11492.5 Chrome/156.0.8078.75 Safari/537.36`, on every request
   * the app's browser makes. A person can browse in it
   * too, so it is a declaration of the app, never of who drove it or which
   * model: the journey shows it as declared, and a person's own signs
   * outrank it (`browserApp`).
   */
  entry('Claude Desktop', 'harness', 'Anthropic', {
    userAgent: ['Claude/'],
    browserApp: true,
  }),
  entry('Google Agent', 'harness', 'Google', { userAgent: ['Google-Agent'] }),
  /*
   * Cloud browsers and fetchers personal agents drive for a person. Manus's
   * browser appends `; Manus-User/1.0` to a Chrome user agent (the
   * knownagents.com Manus-User entry, 2026-12-11) and signs with keys at
   * `api.manus.im` (below). Grok Bot, on Cursor's cloud machines, fetched an
   * API seen in live traffic 2026-12-11 as `Cursor-GrokBot-HTTP/1.0`; its browser
   * signs as `cursorusercontent.com` (below). Amazon's Nova Act appends
   * ` Agent-NovaAct/<version>` to the browser it launches (aws/nova-act
   * playwright.py). A token `isbot` would read as a crawler's: the list wins.
   */
  entry('Manus', 'harness', 'Manus', { userAgent: ['Manus-User/'] }),
  entry('Grok Bot', 'harness', 'Anysphere', {
    userAgent: ['Cursor-GrokBot-HTTP/'],
  }),
  entry('Nova Act', 'harness', 'Amazon', { userAgent: ['Agent-NovaAct/'] }),

  // Assistants: their connectors call servers for a person.
  /* `claude-ai` and `Anthropic`, https://claude.com/docs/connectors/building/testing. */
  entry('Claude', 'assistant', 'Anthropic', {
    clients: ['claude-ai', 'Anthropic'],
  }),
  /*
   * `ChatGPT` as `clientInfo` in Apify's index (above, a secondary capture);
   * `ChatGPT-User` as `clientInfo` on MCP steps Agentrail's API recorded in
   * live traffic (2026-11); `openai-mcp/1.0.0` as the user agent in a server's
   * own log on OpenAI's forum (community.openai.com/t/…/1369456).
   */
  entry('ChatGPT', 'assistant', 'OpenAI', {
    userAgent: ['openai-mcp/'],
    clients: ['ChatGPT', 'ChatGPT-User'],
  }),
  /* `"name":"mcs"`, a server's capture on Microsoft's own Q&A (learn.microsoft.com/en-us/answers/questions/2285775). */
  entry('Copilot Studio', 'assistant', 'Microsoft', { clients: ['mcs'] }),
  /* `"Alexa+ MCP Client"` as `clientInfo`, Amazon's Alexa+ MCP toolkit client lifecycle page (developer.amazon.com, 2026-07-10). */
  entry('Alexa+', 'assistant', 'Amazon', { clients: ['Alexa+ MCP Client'] }),

  // Fetchers: an assistant reading a page because a person asked it to, or a
  // search API reading one live for its caller.
  /*
   * OpenAI, https://developers.openai.com/api/docs/bots: "these actions are
   * initiated by a user". Seen in live traffic 2026-11 as `Mozilla/5.0
   * AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0;
   * +https://openai.com/bot`.
   */
  entry('ChatGPT', 'fetcher', 'OpenAI', { userAgent: ['ChatGPT-User'] }),
  /* Anthropic, https://support.claude.com/en/articles/8896518; in the runner's records above. */
  entry('Claude', 'fetcher', 'Anthropic', { userAgent: ['Claude-User'] }),
  /* Perplexity, https://docs.perplexity.ai/docs/resources/perplexity-crawlers (its table writes a non-breaking hyphen; the user agent an ASCII one). */
  entry('Perplexity', 'fetcher', 'Perplexity', {
    userAgent: ['Perplexity-User'],
  }),
  /* Meta, https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers: "fetches individual links at a user's request". */
  entry('Meta AI', 'fetcher', 'Meta', { userAgent: ['meta-externalfetcher'] }),
  /* Mistral, https://docs.mistral.ai/robots: "for user actions in Vibe". */
  entry('Mistral', 'fetcher', 'Mistral', { userAgent: ['MistralAI-User'] }),
  /* DuckDuckGo, https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot: real-time fetches for an answer, never training; Cloudflare files it as an AI Assistant. */
  entry('DuckDuckGo Assist', 'fetcher', 'DuckDuckGo', {
    userAgent: ['DuckAssistBot'],
  }),
  /* Amazon, https://developer.amazon.com/docs/amazonbot/amazonbot.html: "Amzn-User supports user actions, such as responding to Alexa queries". */
  entry('Amazon', 'fetcher', 'Amazon', { userAgent: ['Amzn-User'] }),
  /* GitHub Copilot's web fetch tool, seen in live traffic 2026-12-11 as `GitHubCopilotRuntime-WebFetch`. */
  entry('GitHub Copilot', 'fetcher', 'GitHub', {
    userAgent: ['GitHubCopilotRuntime-WebFetch'],
  }),
  /*
   * Google, https://developers.google.com/crawling/docs/crawlers-fetchers/
   * google-user-triggered-fetchers: Gemini Notebook (formerly NotebookLM,
   * whose token is "supported until August 2026") and Read Aloud.
   */
  entry('Gemini Notebook', 'fetcher', 'Google', {
    userAgent: ['Google-GeminiNotebook', 'Google-NotebookLM'],
  }),
  entry('Google Read Aloud', 'fetcher', 'Google', {
    userAgent: ['Google-Read-Aloud'],
  }),
  /*
   * Parallel Web Systems, https://parallel.ai/parallel-web-systems-bots:
   * Shap-User accesses "content on behalf of users" and "is not used for
   * crawling the web in an automatic fashion" (ShapBot, its search-index
   * crawler, does that). Seen in live traffic 2026-11 as `Mozilla/5.0
   * AppleWebKit/537.36 (KHTML, like Gecko); compatible; Shap-User/0.1.0`.
   */
  entry('Parallel', 'fetcher', 'Parallel Web Systems', {
    userAgent: ['Shap-User'],
  }),
  /*
   * Exa, https://exauser.crawler.exa.ai: "to fetch a page live when a user,
   * or an application built on the Exa API, asks for its current content";
   * not for crawling, which is ExaSearchBot's (https://crawler.exa.ai). Seen in
   * live traffic 2026-11 as `Mozilla/5.0 (compatible; ExaUser/1.0;
   * +https://exauser.crawler.exa.ai)`. ExaUser-Images,
   * https://exauser-images.crawler.exa.ai: "to fetch an image live when a
   * user, or an application built on the Exa API" asks, as `Mozilla/5.0
   * (compatible; ExaUser-Images/1.0; +https://exauser-images.crawler.exa.ai)`;
   * a token of its own, which a whole-token match never reads as ExaUser.
   */
  entry('Exa', 'fetcher', 'Exa', { userAgent: ['ExaUser', 'ExaUser-Images'] }),
  /*
   * Linkup, https://www.linkup.so/bot: Linkup-User "fetches individual pages
   * on demand, when an application built on the Linkup API requests the
   * content of a specific URL. It does not crawl the web" (LinkupBot does).
   */
  entry('Linkup', 'fetcher', 'Linkup', { userAgent: ['Linkup-User'] }),
  /*
   * Keenable, https://app.keenable.ai/bot: Keenable-User "identifies requests
   * we make on behalf of a person, or an agent acting for one … It does not
   * crawl the web automatically" (KeenableBot does).
   */
  entry('Keenable', 'fetcher', 'Keenable', { userAgent: ['Keenable-User'] }),
  /*
   * Andi, https://andiai.com/bot: "Andi-User fetches a page when someone
   * searching on Andi asks for it" (Andi-SearchBot indexes), as `…
   * (KHTML, like Gecko; compatible; Andi-User/1.0; +https://andiai.com/bot)
   * Chrome/W.X.Y.Z Safari/537.36` or `Andi-User/1.0 (+https://andiai.com/bot)`.
   */
  entry('Andi', 'fetcher', 'Andi', { userAgent: ['Andi-User'] }),

  // Crawlers: they read the web for an index or a training set, or for their
  // operator's own service, never for a task on the page.
  /* OpenAI, https://developers.openai.com/api/docs/bots. */
  entry('GPTBot', 'crawler', 'OpenAI', { userAgent: ['GPTBot'] }),
  entry('OAI-SearchBot', 'crawler', 'OpenAI', { userAgent: ['OAI-SearchBot'] }),
  entry('OAI-AdsBot', 'crawler', 'OpenAI', { userAgent: ['OAI-AdsBot'] }),
  /* Anthropic, https://support.claude.com/en/articles/8896518. */
  entry('ClaudeBot', 'crawler', 'Anthropic', { userAgent: ['ClaudeBot'] }),
  entry('Claude-SearchBot', 'crawler', 'Anthropic', {
    userAgent: ['Claude-SearchBot'],
  }),
  /* Perplexity, https://docs.perplexity.ai/docs/resources/perplexity-crawlers. */
  entry('PerplexityBot', 'crawler', 'Perplexity', {
    userAgent: ['PerplexityBot'],
  }),
  /*
   * Google, https://developers.google.com/crawling/docs/crawlers-fetchers/
   * google-common-crawlers. Seen in live traffic 2026-11 as `(compatible;
   * Googlebot/2.1; +http://www.google.com/bot.html)`, `(compatible;
   * GoogleOther)` and `(compatible; Google-InspectionTool/1.0;)`.
   * `Google-Extended` is a robots.txt token only, sent in no request.
   */
  entry('Googlebot', 'crawler', 'Google', { userAgent: ['Googlebot'] }),
  entry('GoogleOther', 'crawler', 'Google', { userAgent: ['GoogleOther'] }),
  entry('Google-InspectionTool', 'crawler', 'Google', {
    userAgent: ['Google-InspectionTool'],
  }),
  entry('Google-CloudVertexBot', 'crawler', 'Google', {
    userAgent: ['Google-CloudVertexBot'],
  }),
  /*
   * Meta, the page above: `meta-externalagent` trains and indexes;
   * `facebookexternalhit` reads a shared link for its preview, for nobody's
   * task on the page.
   */
  entry('meta-externalagent', 'crawler', 'Meta', {
    userAgent: ['meta-externalagent'],
  }),
  entry('facebookexternalhit', 'crawler', 'Meta', {
    userAgent: ['facebookexternalhit'],
  }),
  /*
   * Amazon, https://developer.amazon.com/docs/amazonbot/amazonbot.html. Seen in
   * live traffic 2026-11 as `(KHTML, like Gecko; compatible; Amazonbot/0.1;
   * +https://developer.amazon.com/support/amazonbot)`.
   */
  entry('Amazonbot', 'crawler', 'Amazon', { userAgent: ['Amazonbot'] }),
  entry('Amzn-SearchBot', 'crawler', 'Amazon', {
    userAgent: ['Amzn-SearchBot'],
  }),
  /* Toutiao Search, https://zhanzhang.toutiao.com/docs/intro/26899: "头条搜索的爬虫UA为“Bytespider”". */
  entry('Bytespider', 'crawler', 'ByteDance', { userAgent: ['Bytespider'] }),
  /* Mistral, https://docs.mistral.ai/robots. */
  entry('MistralAI-Index', 'crawler', 'Mistral', {
    userAgent: ['MistralAI-Index'],
  }),
  entry('MistralAI-Training', 'crawler', 'Mistral', {
    userAgent: ['MistralAI-Training'],
  }),
  /* Apple, https://support.apple.com/en-us/119829; `Applebot-Extended` is a robots.txt token only. */
  entry('Applebot', 'crawler', 'Apple', { userAgent: ['Applebot'] }),
  /* Common Crawl, https://commoncrawl.org/ccbot. */
  entry('CCBot', 'crawler', 'Common Crawl', { userAgent: ['CCBot'] }),
  /*
   * Parallel Web Systems, https://parallel.ai/parallel-web-systems-bots:
   * ShapBot "collects publicly available web content to build and maintain
   * Parallel's search index". Seen in live traffic 2026-11 as `Mozilla/5.0
   * AppleWebKit/537.36 (KHTML, like Gecko); compatible; ShapBot/0.1.0`.
   */
  entry('ShapBot', 'crawler', 'Parallel Web Systems', {
    userAgent: ['ShapBot'],
  }),
  /* MCP surveys and scanners observed in live traffic, November–December 2026. */
  entry('internet-census-mcp-scanner', 'crawler', null, {
    clients: ['internet-census-mcp-scanner'],
  }),
  entry('mcp-fingerprint-probe', 'crawler', null, {
    clients: ['mcp-fingerprint-probe'],
  }),
  entry('agent-index', 'crawler', null, {
    clients: ['agent-index'],
    userAgent: ['agent-index'],
  }),
  entry('mcpservers-review', 'crawler', null, {
    clients: ['mcpservers-review'],
  }),
  entry('moonglade-shadows', 'crawler', null, {
    clients: ['moonglade-shadows'],
  }),
  entry('agent-evidence-scanner', 'crawler', null, {
    clients: ['agent-evidence-scanner'],
    userAgent: ['agent-evidence-scanner/'],
  }),
  entry('SkillsRep-Scanner', 'crawler', null, {
    userAgent: ['SkillsRep-Scanner/'],
  }),
  /*
   * Exa, https://crawler.exa.ai: ExaSearchBot discovers and indexes pages,
   * seen in live traffic 2026-11 as `Mozilla/5.0 (compatible; ExaSearchBot/1.0;
   * +https://crawler.exa.ai/)`; its image crawler, https://images.crawler.exa.ai,
   * `Mozilla/5.0 (compatible; ExaSearchBot-Images/1.0;
   * +https://images.crawler.exa.ai)`.
   */
  entry('ExaSearchBot', 'crawler', 'Exa', {
    userAgent: ['ExaSearchBot', 'ExaSearchBot-Images'],
  }),
  /*
   * Microsoft, https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0:
   * Bingbot, "our standard crawler" (seen in live traffic 2026-11 as `(KHTML, like
   * Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)`),
   * AdIdxBot (`adidxbot/2.0`), which crawls ads for quality control, and
   * MicrosoftPreview, which makes page snapshots.
   */
  entry('Bingbot', 'crawler', 'Microsoft', { userAgent: ['bingbot'] }),
  entry('AdIdxBot', 'crawler', 'Microsoft', { userAgent: ['adidxbot'] }),
  entry('MicrosoftPreview', 'crawler', 'Microsoft', {
    userAgent: ['MicrosoftPreview'],
  }),
  /*
   * Google's common crawlers (the page above): `Googlebot-Image/1.0`, seen in
   * live traffic 2026-11, `Googlebot-Video/1.0` and Storebot-Google; and its
   * special-case crawlers, https://developers.google.com/crawling/docs/
   * crawlers-fetchers/google-special-case-crawlers: `AdsBot-Google
   * (+http://www.google.com/adsbot.html)` and its `AdsBot-Google-Mobile`,
   * Mediapartners-Google, `APIs-Google (+https://developers.google.com/
   * webmasters/APIs-Google.html)` and Google-Safety. A token of its own
   * each, which a whole-token match never reads as Googlebot.
   */
  entry('Googlebot-Image', 'crawler', 'Google', {
    userAgent: ['Googlebot-Image'],
  }),
  entry('Googlebot-Video', 'crawler', 'Google', {
    userAgent: ['Googlebot-Video'],
  }),
  entry('Storebot-Google', 'crawler', 'Google', {
    userAgent: ['Storebot-Google'],
  }),
  entry('AdsBot-Google', 'crawler', 'Google', {
    userAgent: ['AdsBot-Google', 'AdsBot-Google-Mobile'],
  }),
  entry('Mediapartners-Google', 'crawler', 'Google', {
    userAgent: ['Mediapartners-Google'],
  }),
  entry('APIs-Google', 'crawler', 'Google', { userAgent: ['APIs-Google'] }),
  entry('Google-Safety', 'crawler', 'Google', { userAgent: ['Google-Safety'] }),
  /*
   * Meta, the page above: Meta-WebIndexer "navigates the web to improve Meta
   * AI search result quality" (seen in live traffic 2026-11 as `(compatible;
   * meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/
   * webmasters/crawler))`); Meta-ExternalAds crawls for advertising.
   */
  entry('meta-webindexer', 'crawler', 'Meta', {
    userAgent: ['meta-webindexer'],
  }),
  entry('meta-externalads', 'crawler', 'Meta', {
    userAgent: ['meta-externalads'],
  }),
  /* DuckDuckGo, https://duckduckgo.com/duckduckgo-help-pages/results/duckduckbot; seen in live traffic 2026-11 as `DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)`. */
  entry('DuckDuckBot', 'crawler', 'DuckDuckGo', { userAgent: ['DuckDuckBot'] }),
  /*
   * Baidu, https://help.baidu.com/question?prod_id=99&class=476&id=2996
   * (`Mozilla/5.0 (compatible; Baiduspider/2.0;
   * +http://www.baidu.com/search/spider.html)`) and
   * https://ziyuan.baidu.com/wiki/990 (`Baiduspider-render/2.0`), both seen in
   * live traffic 2026-11; its image spider as live traffic showed it,
   * `Baiduspider-image+(+http://www.baidu.com/search/spider.htm)`, whose `+`
   * is part of the word.
   */
  entry('Baiduspider', 'crawler', 'Baidu', {
    userAgent: ['Baiduspider', 'Baiduspider-render', 'Baiduspider-image+'],
  }),
  /* Huawei's Petal Search, https://webmaster.petalsearch.com/site/petalbot; seen in live traffic 2026-11 as `(compatible; PetalBot;+https://webmaster.petalsearch.com/site/petalbot)`. */
  entry('PetalBot', 'crawler', 'Huawei', { userAgent: ['PetalBot'] }),
  /*
   * Yandex, https://yandex.com/support/webmaster/en/robot-workings/check-yandex-robots:
   * `YandexBot/3.0` ("the main indexing robot"; seen in live traffic 2026-11),
   * `YandexMobileBot/3.0`, `YandexImages/3.0` and
   * `YandexRenderResourcesBot/1.0`.
   */
  entry('YandexBot', 'crawler', 'Yandex', { userAgent: ['YandexBot'] }),
  entry('YandexMobileBot', 'crawler', 'Yandex', {
    userAgent: ['YandexMobileBot'],
  }),
  entry('YandexImages', 'crawler', 'Yandex', { userAgent: ['YandexImages'] }),
  entry('YandexRenderResourcesBot', 'crawler', 'Yandex', {
    userAgent: ['YandexRenderResourcesBot'],
  }),
  /* Seznam.cz, https://o-seznam.cz/napoveda/vyhledavani/en/seznambot-crawler/; seen in live traffic 2026-11 as `SeznamBot/4.0`. */
  entry('SeznamBot', 'crawler', 'Seznam.cz', { userAgent: ['SeznamBot'] }),
  /* Cốc Cốc, https://coccoc.com/search/console/en/coc-coc-robots: `coccocbot-web/1.0` and `coccocbot-image/1.0`, both seen in live traffic 2026-11. */
  entry('coccocbot', 'crawler', 'Cốc Cốc', {
    userAgent: ['coccocbot-web', 'coccocbot-image'],
  }),
  /* Qwant, https://help.qwant.com/hc/en-us/articles/51146433634833: `Qwantbot/1.0_12345` (seen in live traffic 2026-11) and `Qwantbot-news/2.0`. */
  entry('Qwantbot', 'crawler', 'Qwant', {
    userAgent: ['Qwantbot', 'Qwantbot-news'],
  }),
  /* Reflection AI, https://reflection.ai/legal/reflectionbot: it visits pages "to help build and improve Reflection AI's models"; seen in live traffic 2026-11. */
  entry('Reflectionbot', 'crawler', 'Reflection AI', {
    userAgent: ['Reflectionbot'],
  }),
  /* Linkup, the page above: LinkupBot builds "the Linkup web search index"; seen in live traffic 2026-11. */
  entry('LinkupBot', 'crawler', 'Linkup', { userAgent: ['LinkupBot'] }),
  /* Keenable, the page above: KeenableBot builds "the Keenable search index"; seen in live traffic 2026-11. */
  entry('KeenableBot', 'crawler', 'Keenable', { userAgent: ['KeenableBot'] }),
  /* Andi, the page above: "Andi-SearchBot indexes pages for search"; seen in live traffic 2026-11. */
  entry('Andi-SearchBot', 'crawler', 'Andi', {
    userAgent: ['Andi-SearchBot'],
  }),
  /*
   * Cloudflare, https://developers.cloudflare.com/browser-run/quick-actions/crawl-endpoint/:
   * a Cloudflare customer's crawl job, which "follows links across the
   * site", as `CloudflareBrowserRenderingCrawler/1.0` (seen in live traffic 2026-11).
   */
  entry('CloudflareBrowserRenderingCrawler', 'crawler', 'Cloudflare', {
    userAgent: ['CloudflareBrowserRenderingCrawler'],
  }),
  /* PostHog, https://posthog.com/docs/ai-research/image-fetcher-bot: it downloads the images session recordings refer to, "for AI training"; seen in live traffic 2026-11. */
  entry('PostHogImageFetcherBot', 'crawler', 'PostHog', {
    userAgent: ['PostHogImageFetcherBot'],
  }),
  /* Allen Institute for AI, https://allenai.org/crawler: `Mozilla/5.0 (compatible) AI2Bot (+https://www.allenai.org/crawler)`, for training. */
  entry('AI2Bot', 'crawler', 'Allen Institute for AI', {
    userAgent: ['AI2Bot'],
  }),
  /* Kagi, https://kagi.com/bot: `Mozilla/5.0 (compatible; Kagibot/1.0; +https://kagi.com/bot)`, its search engine's crawler. */
  entry('Kagibot', 'crawler', 'Kagi', { userAgent: ['Kagibot'] }),
  /*
   * Link previews, read when someone shares a link, for nobody's task on the
   * page, as `facebookexternalhit` above. LinkedIn's preview crawler as
   * live traffic showed it in 2026-11, `LinkedInBot/1.0 (compatible; Mozilla/5.0;
   * Apache-HttpClient +http://www.linkedin.com)` (LinkedIn's own pages,
   * https://www.linkedin.com/help/linkedin/answer/a521928, describe the
   * preview and name no user agent); X's `Twitterbot/1.0`, seen in live traffic
   * 2026-11 and in its cards guide (developer.x.com/en/docs/x-for-websites/
   * cards/guides/getting-started, read from the Internet Archive's
   * 2026-02-06 copy: "with version, such as Twitterbot/1.0"), with its
   * version, since Telegram's preview names it bare (`TelegramBot (like
   * TwitterBot)`); Slack's, https://api.slack.com/robots:
   * `Slackbot-LinkExpanding 1.0`, which "responds to links that Slack users
   * post", and `Slack-ImgProxy 0.19`, which fetches the images posted.
   */
  entry('LinkedInBot', 'crawler', 'LinkedIn', { userAgent: ['LinkedInBot'] }),
  entry('Twitterbot', 'crawler', 'X', { userAgent: ['Twitterbot/'] }),
  entry('Slackbot', 'crawler', 'Slack', {
    userAgent: ['Slackbot-LinkExpanding'],
  }),
  entry('Slack-ImgProxy', 'crawler', 'Slack', {
    userAgent: ['Slack-ImgProxy'],
  }),

  // CLIs, each from the source that writes its user agent.
  /* `fmt.Sprintf("GitHub CLI %s", …)`, cli/cli api/http_client.go. */
  entry('GitHub CLI', 'cli', 'GitHub', { userAgent: ['github cli'] }),
  /* `aws-cli/{version}` first, aws/aws-cli tests/functional/test_useragent.py. */
  entry('AWS CLI', 'cli', 'Amazon', { userAgent: ['aws-cli/'] }),
  /* `"Stripe/v1 stripe-cli/" + version`, stripe/stripe-cli pkg/useragent/useragent.go. */
  entry('Stripe CLI', 'cli', 'Stripe', { userAgent: ['stripe-cli/'] }),
  /* `fmt.Sprintf("flyctl/%s", …)`, superfly/flyctl internal/buildinfo/buildinfo.go. */
  entry('flyctl', 'cli', 'Fly.io', { userAgent: ['flyctl/'] }),
  /* `wrangler/${wranglerVersion}`, cloudflare/workers-sdk packages/wrangler/src/cfetch/internal.ts. */
  entry('Wrangler', 'cli', 'Cloudflare', { userAgent: ['wrangler/'] }),
  /* `"Terraform/%s"`, hashicorp/terraform internal/httpclient/useragent.go. */
  entry('Terraform', 'cli', 'HashiCorp', { userAgent: ['terraform/'] }),
  /* `<command>/<version> (<os>/<arch>) kubernetes/<commit>`, kubernetes/client-go rest/config.go. */
  entry('kubectl', 'cli', 'Kubernetes', { userAgent: ['kubectl/'] }),
  /* `agentrail-cli/${VERSION}`, agentrail-co/agentrail-cli src/mcp.ts. */
  entry('Agentrail CLI', 'cli', 'Agentrail', { userAgent: ['agentrail-cli/'] }),

  // HTTP libraries: programs anyone may run, so never an agent by themselves.
  /* `curl/8.7.1`, the shell tool of both measured harnesses (features/harness.ts). */
  entry('curl', 'library', null, { userAgent: ['curl/'] }),
  /*
   * Each library's default: `python-requests/2.32.4`, `python-httpx/0.28.1`
   * and `Python-urllib/3.9` seen in live traffic 2026-11; aiohttp's
   * `Python/3.x aiohttp/3.x` (aiohttp/http.py, `SERVER_SOFTWARE`).
   */
  entry('Python client', 'library', null, {
    userAgent: [
      'python-requests/',
      'python-httpx/',
      'python-urllib/',
      'aiohttp/',
    ],
  }),
  /*
   * `node` (Node's own `fetch`) and `undici` seen in live traffic 2026-11, and
   * `axios/1.15.2` in the runner's records; node-fetch's
   * `node-fetch/1.0 (+https://github.com/bitinn/node-fetch)` (src/index.js).
   */
  entry('Node.js client', 'library', null, {
    userAgent: ['node', 'undici', 'axios/', 'node-fetch'],
  }),
  /* `Go-http-client/1.1` seen in live traffic 2026-11, net/http's default. */
  entry('Go client', 'library', null, { userAgent: ['go-http-client/'] }),
];

/**
 * The operators whose hosts a verified signature or a client metadata URL
 * can prove, by a host, whole or as a subdomain: the name an agent on it
 * goes by here, and the company that runs it. Each host is the operator's
 * own: its bot page above is served from it or names it. Most rows are a
 * registrable host; where an operator's fetcher and crawler sign from
 * hosts under one domain, the row is the fetcher's own key host.
 */
export const SIGNERS: readonly {
  readonly host: string;
  readonly type: Extract<AgentType, 'assistant' | 'harness' | 'fetcher'>;
  readonly name: string;
  readonly operator: string;
  /** When true, only the exact hostname matches (no descendant subdomains). */
  readonly exact?: true;
}[] = [
  {
    host: 'chatgpt.com',
    type: 'assistant',
    name: 'ChatGPT',
    operator: 'OpenAI',
  },
  {
    host: 'openai.com',
    type: 'assistant',
    name: 'ChatGPT',
    operator: 'OpenAI',
  },
  {
    host: 'anthropic.com',
    type: 'assistant',
    name: 'Claude',
    operator: 'Anthropic',
  },
  {
    host: 'claude.ai',
    type: 'assistant',
    name: 'Claude',
    operator: 'Anthropic',
  },
  {
    host: 'claude.com',
    type: 'assistant',
    name: 'Claude',
    operator: 'Anthropic',
  },
  {
    host: 'perplexity.ai',
    type: 'fetcher',
    name: 'Perplexity',
    operator: 'Perplexity',
  },
  { host: 'google.com', type: 'assistant', name: 'Google', operator: 'Google' },
  /* `https://agent.bot.goog`, Google-Agent's Web Bot Auth identity (the fetchers page above). */
  {
    host: 'bot.goog',
    type: 'harness',
    name: 'Google Agent',
    operator: 'Google',
  },
  /*
   * Personal agents' Web Bot Auth key hosts, each exact (no subdomains) as its
   * `Signature-Agent` names it, with its key directory read 2026-12-11:
   * Muse's cloud browser signs some sessions as `https://muse.ai`; Manus's
   * as `https://api.manus.im`; Grok Bot's, on Cursor's cloud machines, as
   * `https://cursorusercontent.com`, which proves Cursor's host and not
   * which of its agents, so it names Cursor. Instinct publishes no
   * signature, user agent or address: nothing names it.
   */
  {
    host: 'muse.ai',
    type: 'harness',
    name: 'Muse',
    operator: 'Meta',
    exact: true,
  },
  {
    host: 'api.manus.im',
    type: 'harness',
    name: 'Manus',
    operator: 'Manus',
    exact: true,
  },
  {
    host: 'cursorusercontent.com',
    type: 'harness',
    name: 'Cursor',
    operator: 'Anysphere',
    exact: true,
  },
  /*
   * The fetchers' own key hosts, from their bot pages above: each exact,
   * so no row covers the operator's crawler, whose keys are at
   * `shapbot.parallel.ai`, `crawler.exa.ai` and `images.crawler.exa.ai`.
   * In live traffic 2026-11 their requests carry these signatures, unchecked.
   */
  {
    host: 'shap-user.parallel.ai',
    type: 'fetcher',
    name: 'Parallel',
    operator: 'Parallel Web Systems',
    exact: true,
  },
  {
    host: 'exauser.crawler.exa.ai',
    type: 'fetcher',
    name: 'Exa',
    operator: 'Exa',
    exact: true,
  },
  {
    host: 'exauser-images.crawler.exa.ai',
    type: 'fetcher',
    name: 'Exa',
    operator: 'Exa',
    exact: true,
  },
];

/**
 * The categories an edge platform verifies a bot as, of the bots that read
 * the web for an index or a training set and do nobody's task: a journey of
 * one of these is a crawler's. An assistant fetching a page because a person
 * asked (`AI Assistant`) is in none of them. Cloudflare's own names
 * (`cf.verifiedBotCategory`, the only platform agentrail-js's edge recorder
 * reads them from), as its legacy categories spell them, which rules still
 * match: https://developers.cloudflare.com/bots/concepts/bot/verified-bots/#legacy-categories.
 * Left out, as tools someone runs on a site rather than an index of the web:
 * Search Engine Optimization, Aggregator, Academic Research, Feed Fetcher,
 * Page Preview, Monitoring & Analytics, Security.
 */
export const CRAWLING_BOT_CATEGORIES: ReadonlySet<string> = new Set([
  'AI Crawler',
  'AI Search',
  'Search Engine Crawler',
  'Archiver',
]);

/** Directories SDKs may contact by default. Recognition alone never grants access. */
export const SDK_DEFAULT_SIGNERS = [
  'chatgpt.com',
  'openai.com',
  'google.com',
  'anthropic.com',
  'claude.ai',
  'perplexity.ai',
] as const;

/** Opt-in edge verification uses only these exact personal agent and fetcher hosts. */
export const CANARY_AGENT_SIGNERS = [
  'muse.ai',
  'api.manus.im',
  'cursorusercontent.com',
  'shap-user.parallel.ai',
  'exauser.crawler.exa.ai',
  'exauser-images.crawler.exa.ai',
] as const;
