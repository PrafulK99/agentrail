import {
  productTourSampleIdPrefix,
  type CurrentContextResponse,
} from '@agentrail/contracts';

export function sampleId(number: number) {
  return `${productTourSampleIdPrefix}${number.toString(16).padStart(12, '0')}`;
}

export const ids = {
  org: sampleId(1),
  workspace: sampleId(2),
  product: sampleId(3),
  workflow: sampleId(4),
  workflowVersion: sampleId(5),
  scenario: sampleId(6),
  scenarioVersion: sampleId(7),
  topic: sampleId(8),
  tag: sampleId(9),
  vault: sampleId(10),
  recommendation: sampleId(11),
  fixedRecommendation: sampleId(12),
  journey: sampleId(13),
  scan: sampleId(14),
  project: sampleId(15),
  run: sampleId(16),
  stop: sampleId(17),
};

export const domain = 'kestrel.example.com';
export const product = { key: 'kestrel', name: 'Kestrel' };
export const workflowTitle = 'Connect a repository';
export const ask =
  'Connect a private repository to Kestrel and verify that it syncs.';
export const scopeFailure =
  'The GitHub installation does not have access to this repository.';
export const agentModels = [
  { id: sampleId(21), agent: 'claude-code', model: 'claude-sonnet-4-6' },
  { id: sampleId(22), agent: 'codex', model: 'gpt-5.4' },
] satisfies [
  { id: string; agent: string; model: string },
  { id: string; agent: string; model: string },
];
const hourMs = 60 * 60 * 1000;
export const hoursAgo = (now: Date, hours: number) =>
  new Date(now.getTime() - hours * hourMs).toISOString();
export const daysAgo = (now: Date, days: number) => hoursAgo(now, days * 24);
export const utcDay = (now: Date, days: number) =>
  daysAgo(now, days).slice(0, 10);

export function pageOf<T>(items: readonly T[], page: number, pageSize: number) {
  return {
    items: items.slice((page - 1) * pageSize, page * pageSize),
    total: items.length,
    page,
    pageSize,
  };
}

export function buildTourContext(): CurrentContextResponse {
  const workspace = {
    id: ids.workspace,
    orgId: ids.org,
    name: product.name,
    websiteUrl: `https://${domain}`,
    normalizedDomain: domain,
  };
  return {
    organization: { id: ids.org, name: product.name },
    role: 'admin',
    journeyAlertEmails: false,
    capabilities: [],
    workspace,
    workspaces: { items: [workspace], nextCursor: null },
  };
}
