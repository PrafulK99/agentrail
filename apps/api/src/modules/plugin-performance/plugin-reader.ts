import type { PluginDetail } from '@agentrail/contracts';

// Older web bundles parse a plugin with a strict schema that has no
// `mcpSurface`. A reader opts in to it, so an open tab of an earlier build
// still reads the plugin while the API it calls is newer.
export function pluginForReader(value: PluginDetail, mcpSurface: boolean) {
  if (mcpSurface) return value;
  const original = { ...value };
  delete original.mcpSurface;
  return original;
}
