import { z } from 'zod';
import type { AgentReadinessAccessibilityNode } from '@agentrail/readiness-contracts';
import type { CDPSession } from 'playwright-core';
import { parseDocument } from '@agentrail/agent-readiness';
import { observationWorld } from './webmcp-observer.js';
import { canonicalUrl, type UrlPolicy } from '../url-policy.js';
import { SiteFailureError } from '../errors.js';
const snapshotSchema = z
  .object({
    html: z.string(),
    url: z.string(),
    base: z.string(),
    declarations: z.array(
      z
        .object({
          name: z.string(),
          description: z.string(),
          complete: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();
export async function captureStructure(
  session: CDPSession,
  urlPolicy: UrlPolicy,
) {
  const tree = await session.send('Page.getFrameTree');
  const world = await session.send('Page.createIsolatedWorld', {
    frameId: tree.frameTree.frame.id,
    worldName: observationWorld,
  });
  const result = await session.send('Runtime.evaluate', {
    contextId: world.executionContextId,
    returnByValue: true,
    expression: `(() => {
      const declarations=[...document.querySelectorAll('form[toolname]')].map(form=>({name:form.getAttribute('toolname')??'',description:form.getAttribute('tooldescription')??'',complete:true}));
      return {html:document.documentElement?.outerHTML ?? '',url:document.URL,base:document.baseURI,declarations};
    })()`,
  });
  if (result.exceptionDetails)
    throw new SiteFailureError(
      'browser.structure_failed',
      "Reading the page's structure in Chrome failed: the page's script threw",
    );
  const captured = snapshotSchema.parse(result.result.value);
  const documentUrl = canonicalUrl(captured.url, urlPolicy).href;
  const baseUrl = canonicalUrl(captured.base, urlPolicy).href;
  const document = parseDocument(captured.html, documentUrl);
  return {
    contextId: world.executionContextId,
    /** The document as Chrome holds it once read: a capture stores these bytes. */
    html: captured.html,
    documentUrl,
    baseUrl,
    declarations: captured.declarations,
    structure: {
      text: document.text,
      headings: [...document.headings],
      landmarks: document.landmarks,
      controls: [...document.controls],
      complete: document.complete,
    },
  };
}
/** An accessibility value as text, as Chrome gave it. */
function axText(value: { value?: unknown } | undefined): string {
  const raw = value?.value;
  if (raw === undefined || raw === null) return '';
  return typeof raw === 'string' ? raw : JSON.stringify(raw);
}
/** Chrome's whole accessibility tree for the page, recorded as given. */
export async function captureAccessibility(
  session: CDPSession,
): Promise<AgentReadinessAccessibilityNode[]> {
  const { nodes } = await session.send('Accessibility.getFullAXTree');
  return nodes.map((node) => ({
    nodeId: node.nodeId,
    parentId: node.parentId ?? null,
    role: axText(node.role),
    name: axText(node.name),
    description: axText(node.description),
    ignored: node.ignored,
    properties: (node.properties ?? []).map((property) => ({
      name: property.name,
      value: axText(property.value),
    })),
  }));
}
