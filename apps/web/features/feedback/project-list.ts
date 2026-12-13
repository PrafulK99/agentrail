export const PROJECT_PAGE_SIZES = [5, 10, 20] as const;

export const PROJECT_STATUS_FILTERS = [
  'all',
  'accepting',
  'paused',
  'suspended',
] as const;

export type ProjectStatusFilter = (typeof PROJECT_STATUS_FILTERS)[number];

export function hostedPageLabel(url: string) {
  const parsed = URL.parse(url);
  if (!parsed) return url;
  return `${parsed.host}${parsed.pathname}${parsed.search}`;
}

// What comes before the slug in a project's page address. A new project has
// no address yet; only the path is known.
export function addressPrefix(
  project: { pageUrl: string; slug: string } | undefined,
) {
  if (!project) return '/p/';
  const label = hostedPageLabel(project.pageUrl);
  return label.endsWith(project.slug)
    ? label.slice(0, label.length - project.slug.length)
    : label;
}
