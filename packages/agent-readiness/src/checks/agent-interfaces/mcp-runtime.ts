import type { Observation, Assertion } from '@agentrail/readiness-contracts';
import { object, result } from '../api-auth/metadata.js';
import { parseMarkdown } from '../foundations/markdown.js';
import { mcpResultValid, mcpResultReason, parameterSchema } from './schema.js';

/**
 * An address that names an MCP server: an mcp.* host or a path ending /mcp
 * or /sse. The collector handshakes with such an address that llms.txt or an
 * ARD entry names, and the checks count it as named, by this one rule.
 */
export function mcpAddress(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.hostname.startsWith('mcp.') || /\/(?:mcp|sse)\/?$/u.test(u.pathname);
}

/** The MCP server addresses an llms.txt names, in its links or as bare URLs. */
export function llmsMcpAddresses(text: string): string[] {
  return [
    ...new Set(
      [
        ...parseMarkdown(text).links,
        // A backtick ends a bare address too: an llms.txt can name its
        // server as inline code (`https://shop.example.com/api/mcp`).
        ...(text.match(/https?:\/\/[^\s)<>"'`]+/gu) ?? []),
      ].filter(mcpAddress),
    ),
  ];
}
export const mcpVersions = ['2025-11-25', '2026-07-28'] as const;
export const mcpListMethods = [
  'tools/list',
  'resources/list',
  'resources/templates/list',
  'prompts/list',
] as const;
export function inspectMcpRuntime(o: Observation): Assertion[] {
  let reason: string | null = null;
  const p = object(o.payload) && object(o.payload.mcp) ? o.payload.mcp : null;
  if (
    !p ||
    p.schemaVersion !== 1 ||
    !mcpVersions.includes(p.version as (typeof mcpVersions)[number])
  )
    reason = 'mcp.unsupported_runtime_profile';
  else if (o.state !== 'complete' || p.complete !== true)
    reason =
      typeof p.reasonCode === 'string'
        ? p.reasonCode
        : 'mcp.incomplete_metadata';
  else if (
    !Array.isArray(p.results) ||
    p.results.length === 0 ||
    p.results.length > 11
  )
    reason = 'mcp.invalid_metadata';
  else
    for (const r of p.results) {
      if (
        !object(r) ||
        typeof r.method !== 'string' ||
        ![
          p.version === '2025-11-25' ? 'initialize' : 'server/discover',
          ...mcpListMethods,
        ].includes(r.method)
      ) {
        reason = 'mcp.invalid_metadata';
        break;
      }
      const resultReason = mcpResultReason(String(p.version), r.result);
      if (resultReason) {
        reason = resultReason;
        break;
      }
      if (!mcpResultValid(String(p.version), r.method, r.result)) {
        reason = 'mcp.invalid_metadata';
        break;
      }
      if (object(r.result) && Array.isArray(r.result.tools))
        for (const tool of r.result.tools)
          if (object(tool)) reason ??= parameterSchema(tool.inputSchema);
    }
  if (!reason && p && Array.isArray(p.results)) {
    const first: unknown = p.results[0];
    const expected =
      p.version === '2025-11-25' ? 'initialize' : 'server/discover';
    if (
      !object(first) ||
      first.method !== expected ||
      !object(first.result) ||
      !object(first.result.capabilities)
    )
      reason = 'mcp.invalid_metadata';
    else {
      for (const method of mcpListMethods)
        if (
          Object.hasOwn(
            first.result.capabilities,
            method.split('/')[0] ?? '',
          ) &&
          !p.results.some((r) => object(r) && r.method === method)
        )
          reason = 'mcp.incomplete_metadata';
      const names = new Map<string, Set<string>>();
      for (const r of p.results.slice(1)) {
        if (
          !object(r) ||
          typeof r.method !== 'string' ||
          !mcpListMethods.includes(
            r.method as (typeof mcpListMethods)[number],
          ) ||
          !object(r.result)
        ) {
          reason = 'mcp.invalid_metadata';
          break;
        }
        const key =
          r.method === 'tools/list'
            ? 'tools'
            : r.method === 'prompts/list'
              ? 'prompts'
              : r.method === 'resources/list'
                ? 'resources'
                : 'resourceTemplates';
        const items = r.result[key];
        if (!Array.isArray(items)) continue;
        const seen = names.get(key) ?? new Set<string>();
        names.set(key, seen);
        for (const item of items)
          if (object(item)) {
            const id = String(
              key === 'resources'
                ? item.uri
                : key === 'resourceTemplates'
                  ? item.uriTemplate
                  : item.name,
            );
            if (seen.has(id)) reason = 'mcp.invalid_duplicate_definition';
            seen.add(id);
          }
      }
    }
  }
  return [
    result('metadata-shape', reason, o),
    result('metadata-consistency', reason, o),
  ];
}
