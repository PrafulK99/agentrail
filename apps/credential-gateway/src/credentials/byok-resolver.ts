import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  mintSimulationGatewayStamp,
  SIMULATION_GATEWAY_STAMP_HEADER,
} from '@agentrail/simulation-tokens';
import type { Logger } from 'pino';
import { z } from 'zod';

import {
  DIRECT_PROVIDER_ENDPOINTS,
  type ProviderEndpoint,
} from '../forwarding/provider-endpoint.js';

const MAX_CACHE_ENTRIES = 1_000;
const MAX_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_LOOKUP_TIMEOUT_MS = 5_000;

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a = -1, b = -1] = nums;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(lower) === 4) return isPrivateOrReservedIpv4(lower);
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice('::ffff:'.length);
    if (isIP(mapped) === 4) return isPrivateOrReservedIpv4(mapped);
    return true;
  }
  return (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fe80:') ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('ff')
  );
}

function isPrivateOrReservedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal'
  ) {
    return true;
  }
  if (isIP(lower) !== 0) return isPrivateOrReservedIp(lower);
  return false;
}

/**
 * Whether an organization's own key names an Azure AI host, which reads its
 * key from `api-key`. The organization's endpoint, never the deployment's
 * Azure resource (`vendor-azure.ts`), which a BYOK run never uses.
 */
function isAzureAiHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower.endsWith('.openai.azure.com') ||
    lower.endsWith('.cognitiveservices.azure.com') ||
    lower.endsWith('.services.ai.azure.com')
  );
}

const byokGatewayResponseSchema = z.strictObject({
  source: z.literal('byok'),
  provider: z.string().min(1),
  baseUrl: z.string().url().nullable(),
  apiKey: z.string().min(1),
});

type ByokPayload = z.infer<typeof byokGatewayResponseSchema>;

export type ByokResolution =
  | {
      readonly source: 'byok';
      readonly endpoint: ProviderEndpoint;
      readonly credential: string;
    }
  | { readonly source: 'unavailable'; readonly reason: string };

export interface ByokResolver {
  resolve(input: {
    readonly executionId: string;
    readonly credentialId: string;
    readonly provider: string;
    readonly expiresAt: Date;
  }): Promise<ByokResolution>;
}

function normalizedPathPrefix(pathname: string): string | undefined {
  const stripped = pathname.replace(/\/v1\/?$/, '').replace(/\/$/, '');
  return stripped.length > 0 ? stripped : undefined;
}

function defaultQueryParamsOf(
  parsed: URL,
): Readonly<Record<string, string>> | undefined {
  const params: Record<string, string> = {};
  for (const [key, value] of parsed.searchParams.entries()) {
    if (/[\r\n]/.test(key) || /[\r\n]/.test(value)) return undefined;
    params[key] = value;
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

type LookupAll = (
  hostname: string,
  options: { readonly all: true },
) => Promise<readonly { readonly address: string; readonly family?: number }[]>;

async function endpointFromUrl(
  baseUrl: string,
  defaultHeader: ProviderEndpoint['credentialHeader'],
  defaultPrefix: string,
  allowInsecureLocalBaseUrl: boolean,
  lookupFn: LookupAll,
): Promise<ProviderEndpoint | undefined> {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch (error: unknown) {
    if (!(error instanceof TypeError)) throw error;
    return undefined;
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return undefined;
  }
  const isHttps = parsed.protocol === 'https:';
  const isHttp = parsed.protocol === 'http:';
  if (!isHttps && !(allowInsecureLocalBaseUrl && isHttp)) {
    return undefined;
  }
  let resolvedAddress: ProviderEndpoint['resolvedAddress'];
  if (!allowInsecureLocalBaseUrl) {
    if (isPrivateOrReservedHostname(parsed.hostname)) {
      return undefined;
    }
    try {
      const addresses = await lookupFn(parsed.hostname, { all: true });
      if (
        addresses.length === 0 ||
        addresses.some((entry) => isPrivateOrReservedIp(entry.address))
      ) {
        return undefined;
      }
      const first = addresses[0];
      if (first !== undefined) {
        const ipVersion = isIP(first.address);
        if (ipVersion === 4 || ipVersion === 6) {
          resolvedAddress = { address: first.address, family: ipVersion };
        }
      }
    } catch (error: unknown) {
      if (!(error instanceof Error)) throw error;
      return undefined;
    }
  }
  const secure = isHttps;
  const port = parsed.port === '' ? (secure ? 443 : 80) : Number(parsed.port);
  const pathPrefix = normalizedPathPrefix(parsed.pathname);
  const azure = isAzureAiHost(parsed.hostname);
  const credentialHeader = azure ? 'api-key' : defaultHeader;
  const credentialPrefix = azure ? '' : defaultPrefix;
  const defaultQueryParams = defaultQueryParamsOf(parsed);
  return {
    host: parsed.hostname,
    port,
    secure,
    credentialHeader,
    credentialPrefix,
    ...(pathPrefix === undefined ? {} : { pathPrefix }),
    ...(defaultQueryParams === undefined ? {} : { defaultQueryParams }),
    ...(resolvedAddress === undefined ? {} : { resolvedAddress }),
  };
}

async function buildByokEndpoint(
  payload: ByokPayload,
  allowInsecureLocalBaseUrl: boolean,
  lookupFn: LookupAll,
): Promise<ProviderEndpoint | undefined> {
  if (/[\r\n]/.test(payload.apiKey)) return undefined;
  const base = Object.hasOwn(DIRECT_PROVIDER_ENDPOINTS, payload.provider)
    ? DIRECT_PROVIDER_ENDPOINTS[payload.provider]
    : undefined;
  if (base === undefined) return undefined;
  if (payload.baseUrl === null) {
    return base;
  }
  if (payload.provider === 'cursor') {
    return undefined;
  }
  return endpointFromUrl(
    payload.baseUrl,
    base.credentialHeader,
    base.credentialPrefix,
    allowInsecureLocalBaseUrl,
    lookupFn,
  );
}

interface CacheEntry {
  readonly value: ByokResolution;
  readonly expiresAtMs: number;
}

/**
 * Resolves a run's frozen organization BYOK model credential from the control
 * plane over the gateway-stamped internal route. Never called for platform runs
 * (tokens without a `byokCredentialId`) and never falls back to Agentrail keys
 * on lookup errors or 404s.
 */
export function createByokResolver(input: {
  readonly controlUrl: string;
  readonly secret: string;
  readonly logger: Logger;
  readonly now: () => number;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly lookupFn?: LookupAll;
  /** Test-only opt-in for local loopback HTTP stubs; always false in production. */
  readonly allowInsecureLocalBaseUrl?: boolean;
}): ByokResolver {
  const baseUrl = input.controlUrl.replace(/\/+$/, '');
  const timeoutMs = input.timeoutMs ?? DEFAULT_LOOKUP_TIMEOUT_MS;
  const fetchFn = input.fetchFn ?? fetch;
  const lookupFn = input.lookupFn ?? lookup;
  const allowInsecureLocalBaseUrl = input.allowInsecureLocalBaseUrl === true;
  const cache = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<ByokResolution>>();

  function pruneExpired(nowMs: number): void {
    for (const [key, entry] of cache) {
      if (entry.expiresAtMs <= nowMs) cache.delete(key);
    }
  }

  function writeCache(
    key: string,
    value: ByokResolution,
    expiresAtMs: number,
  ): void {
    if (value.source === 'unavailable') return;
    if (cache.size >= MAX_CACHE_ENTRIES) {
      pruneExpired(input.now());
      while (cache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) break;
        cache.delete(oldestKey);
      }
    }
    cache.set(key, { value, expiresAtMs });
  }

  async function fetchResolution(
    executionId: string,
    credentialId: string,
    provider: string,
  ): Promise<ByokResolution> {
    const url = `${baseUrl}/internal/simulations/provider-credentials/${encodeURIComponent(executionId)}?provider=${encodeURIComponent(provider)}&credentialId=${encodeURIComponent(credentialId)}`;
    const stamp = mintSimulationGatewayStamp({
      secret: input.secret,
      issuedAt: new Date(input.now()),
    });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs).unref();
    try {
      const response = await fetchFn(url, {
        method: 'GET',
        headers: {
          [SIMULATION_GATEWAY_STAMP_HEADER]: stamp,
          accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        input.logger.warn(
          { executionId, credentialId, provider, status: response.status },
          'control plane returned a non-200 status for frozen BYOK lookup',
        );
        return {
          source: 'unavailable',
          reason: `control plane answered ${String(response.status)} during BYOK lookup`,
        };
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error;
        return {
          source: 'unavailable',
          reason: 'control plane returned invalid JSON during BYOK lookup',
        };
      }
      const parsed = byokGatewayResponseSchema.safeParse(body);
      if (!parsed.success) {
        input.logger.warn(
          { executionId, credentialId, provider, issues: parsed.error.issues },
          'control plane returned an invalid BYOK provider payload',
        );
        return {
          source: 'unavailable',
          reason: 'control plane returned an invalid BYOK payload',
        };
      }
      const endpoint = await buildByokEndpoint(
        parsed.data,
        allowInsecureLocalBaseUrl,
        lookupFn,
      );
      if (endpoint === undefined) {
        input.logger.warn(
          { executionId, credentialId, provider },
          'configured BYOK provider credential could not be mapped to an upstream endpoint',
        );
        return {
          source: 'unavailable',
          reason:
            'configured BYOK provider credential has an invalid endpoint or key',
        };
      }
      return {
        source: 'byok',
        endpoint,
        credential: parsed.data.apiKey,
      };
    } catch (error: unknown) {
      input.logger.warn(
        { executionId, credentialId, provider, err: error },
        'failed to look up BYOK provider credential from control plane',
      );
      return {
        source: 'unavailable',
        reason: 'control plane could not be reached for BYOK lookup',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async resolve({ executionId, credentialId, provider, expiresAt }) {
      const nowMs = input.now();
      const key = `${executionId}:${credentialId}:${provider}`;
      const cached = cache.get(key);
      if (cached !== undefined && cached.expiresAtMs > nowMs) {
        return cached.value;
      }
      if (cached !== undefined) {
        cache.delete(key);
      }
      const existing = inflight.get(key);
      if (existing !== undefined) {
        return existing;
      }
      const lookupPromise = fetchResolution(executionId, credentialId, provider)
        .then((result) => {
          const ttl = Math.min(
            expiresAt.getTime(),
            input.now() + MAX_CACHE_TTL_MS,
          );
          writeCache(key, result, ttl);
          return result;
        })
        .finally(() => {
          inflight.delete(key);
        });
      inflight.set(key, lookupPromise);
      return lookupPromise;
    },
  };
}
