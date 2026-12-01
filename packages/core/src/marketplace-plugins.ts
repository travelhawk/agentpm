import path from 'node:path';

import { nativePluginRoot } from '@agentpm/adapters';
import { pathExists } from '@agentpm/fs';
import {
  makeId,
  nowIso,
  type CatalogEntryRecord,
  type DetectedEntry,
  type EntryKind,
  type InspectionReport,
  type InstallRecord,
} from '@agentpm/shared';

// A marketplace repository can list plugins that live in other git
// repositories. Each one becomes a catalog row of the marketplace source whose
// `repo` is the plugin repository, like a registry entry that points at git.
// Install and update then clone that repository and link the plugin folder.

export function catalogEntriesFromRemotePlugins(
  sourceId: string,
  report: InspectionReport,
): CatalogEntryRecord[] {
  return (report.remotePlugins ?? []).map((plugin) => ({
    id: makeId(
      'cat',
      sourceId,
      plugin.name,
      'marketplace',
      plugin.locator,
      plugin.path,
      plugin.adapter,
      'plugin',
    ),
    sourceId,
    name: plugin.name,
    description: plugin.description,
    repo: plugin.locator,
    ref: plugin.ref,
    path: plugin.path,
    adapterHint: plugin.adapter,
    tags: [plugin.adapter, 'plugin'],
    metadata: {
      kind: 'plugin',
      marketplacePlugin: true,
      marketplaceSourceType: plugin.sourceType,
    },
    createdAt: nowIso(),
    updatedAt: nowIso(),
  }));
}

export function isMarketplacePluginEntry(entry: CatalogEntryRecord): boolean {
  return entry.metadata.marketplacePlugin === true;
}

// Claude Code accepts a marketplace plugin folder without its own
// `.claude-plugin/plugin.json` (the marketplace entry describes it). Detection
// then finds nothing, so build the entry from the catalog row when the folder
// is there.
export async function marketplacePluginEntry(
  entry: CatalogEntryRecord,
  repoRoot: string,
): Promise<DetectedEntry | null> {
  if (!isMarketplacePluginEntry(entry) || !entry.adapterHint) {
    return null;
  }
  const relativePath = entry.path ?? '.';
  if (!(await pathExists(path.join(repoRoot, relativePath)))) {
    return null;
  }
  return {
    name: entry.name,
    relativePath,
    rootRelativePath: relativePath,
    adapter: entry.adapterHint,
    kind: 'plugin',
    warnings: [],
  };
}

/** True when the install lives in AgentPM's managed plugin marketplace. */
export function isPluginInstallRecord(
  install: Pick<InstallRecord, 'scopeRoot' | 'adapter' | 'targetPath'>,
): boolean {
  const pluginRoot = path.resolve(
    install.scopeRoot,
    nativePluginRoot(install.adapter),
  );
  return path.resolve(install.targetPath).startsWith(pluginRoot + path.sep);
}

/** The kind of an install, read from where it was linked. */
export function installEntryKind(
  install: Pick<InstallRecord, 'scopeRoot' | 'adapter' | 'targetPath'>,
): EntryKind {
  if (isPluginInstallRecord(install)) {
    return 'plugin';
  }
  const relative = path
    .relative(install.scopeRoot, install.targetPath)
    .split(path.sep)
    .join('/');
  if (relative.startsWith('subagents/')) {
    return 'subagent';
  }
  if (relative.startsWith('.claude/agents/')) {
    return 'agent';
  }
  return 'skill';
}
