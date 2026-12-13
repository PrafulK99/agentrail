import type { CDPSession } from 'playwright-core';
import { z } from 'zod';
import { agentReadinessBrowserToolSchema } from '@agentrail/readiness-contracts';
import { SiteFailureError } from '../errors.js';

export const observationWorld = 'agentrail-native-observation-v1';
const nativeSnapshotSchema = z
  .object({
    supported: z.boolean(),
    incomplete: z.boolean(),
    tools: z.array(agentReadinessBrowserToolSchema),
  })
  .strict();
// This isolated world has its own Document wrapper/prototypes. Target scripts
// cannot replace this saved native getTools or our snapshot closure.
// getTools() reports the registry, not the call that filled it: whether a
// page registered through document.modelContext or the deprecated
// navigator.modelContext alias is not visible here, so it is not recorded.
export async function installWebMcpObserver(
  session: CDPSession,
): Promise<void> {
  await session.send('Page.enable');
  await session.send('Page.addScriptToEvaluateOnNewDocument', {
    worldName: observationWorld,
    source: String.raw`(() => {
      const api = document.modelContext;
      const get = api && typeof api.getTools === 'function' ? api.getTools.bind(api) : null;
      const observed = new Map();
      let incomplete = false;
      async function snapshot() {
        if (!get) return {supported:false,incomplete:false,tools:[]};
        try {
          const current = await get();
          const active = new Set();
          for (const tool of current) {
            if (tool.window !== window) {incomplete=true;continue;}
            if (typeof tool.name !== 'string' || typeof tool.description !== 'string' || typeof tool.inputSchema !== 'string' || typeof tool.origin !== 'string') {incomplete=true;continue;}
            const key = tool.origin + '/' + tool.name;
            active.add(key);
            const hints = tool.annotations;
            let annotations = null;
            if (hints && typeof hints === 'object') {
              annotations = {};
              for (const hint of ['readOnlyHint','untrustedContentHint','consequentialHint']) if (typeof hints[hint] === 'boolean') annotations[hint] = hints[hint];
            }
            observed.set(key,{name:tool.name,description:tool.description,inputSchemaJson:tool.inputSchema,origin:tool.origin,active:true,annotations});
          }
          for (const [key,tool] of observed) tool.active=active.has(key);
        } catch {incomplete=true;}
        return {supported:true,incomplete,tools:[...observed.values()].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)};
      }
      if (get) api.addEventListener('toolchange', () => {void snapshot();});
      Object.defineProperty(globalThis,'__agentrailNativeSnapshot',{value:snapshot,writable:false,configurable:false});
    })();`,
  });
}
export async function readWebMcp(session: CDPSession, contextId: number) {
  const result = await session.send('Runtime.evaluate', {
    expression: 'globalThis.__agentrailNativeSnapshot()',
    contextId,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails)
    throw new SiteFailureError(
      'browser.native_observation_failed',
      "Reading the page's WebMCP tools in Chrome failed: the observer's script threw",
    );
  return nativeSnapshotSchema.parse(result.result.value);
}
