import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { nativeSkillRoot } from '@agentpm/adapters';
import { realpathOrNull } from '@agentpm/fs';
import { resolveReleasePath } from '@agentpm/git';
import type {
  AdapterId,
  CacheRepoRecord,
  InstallRecord,
} from '@agentpm/shared';

// The cache holds one folder per repository (`cache_<hash>`) with one checkout
// per revision below `r/`. `push` used to keep a clone per target
// (`push-target_<hash>`); those are leftovers now. A folder is only removed
// when no install record, no source and no link in an agent skill folder
// points into it.

const PUSH_TARGET_PREFIX = 'push-target_';
const LINK_FOLDER_ADAPTERS: AdapterId[] = ['claude', 'generic', 'codex'];

export interface CachePruneInput {
  reposDir: string;
  cacheRepos: CacheRepoRecord[];
  installs: InstallRecord[];
  sourceIds: Set<string>;
  /** Limit the prune to these cache keys. Omit to prune the whole cache. */
  onlyCacheKeys?: Set<string> | undefined;
}

export interface CachePrunePlan {
  removePaths: string[];
  removeRecords: string[];
}

function comparable(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(comparable(parent), comparable(child));
  return (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  );
}

/** Agent skill folders in the user home whose links protect cache folders. */
export function homeLinkFolders(): string[] {
  return LINK_FOLDER_ADAPTERS.map((adapter) =>
    path.join(os.homedir(), nativeSkillRoot(adapter)),
  );
}

async function linkTargetsIn(folder: string): Promise<string[]> {
  const entries = await fs
    .readdir(folder, { withFileTypes: true })
    .catch(() => []);
  const targets: string[] = [];
  for (const entry of entries) {
    const linkPath = path.join(folder, entry.name);
    const stats = await fs.lstat(linkPath).catch(() => null);
    if (!stats?.isSymbolicLink()) {
      continue;
    }
    const real = await realpathOrNull(linkPath);
    if (real) {
      targets.push(real);
    }
    // A broken link still names its target: keep that, too.
    const raw = await fs.readlink(linkPath).catch(() => null);
    if (raw) {
      targets.push(path.resolve(folder, raw));
    }
  }
  return targets;
}

async function protectedPaths(
  input: CachePruneInput,
  referencedKeys: Set<string>,
): Promise<string[]> {
  const result: string[] = [];
  for (const install of input.installs) {
    result.push(path.resolve(install.linkTarget));
    const real = await realpathOrNull(install.targetPath);
    if (real) {
      result.push(real);
    }
  }
  for (const record of input.cacheRepos) {
    if (referencedKeys.has(record.cacheKey) && record.currentRevision) {
      result.push(resolveReleasePath(record.basePath, record.currentRevision));
    }
  }
  for (const folder of homeLinkFolders()) {
    result.push(...(await linkTargetsIn(folder)));
  }
  return result;
}

const RUNNING_PUSH_GRACE_MS = 60 * 60 * 1000;

async function isRecent(folder: string): Promise<boolean> {
  const stats = await fs.stat(folder).catch(() => null);
  return stats !== null && Date.now() - stats.mtimeMs < RUNNING_PUSH_GRACE_MS;
}

async function childDirectories(folder: string): Promise<string[]> {
  const entries = await fs
    .readdir(folder, { withFileTypes: true })
    .catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(folder, entry.name))
    .sort();
}

export async function planCachePrune(
  input: CachePruneInput,
): Promise<CachePrunePlan> {
  const usedByInstall = new Set(
    input.installs
      .map((install) => install.cacheKey)
      .filter((key): key is string => Boolean(key)),
  );
  const referencedKeys = new Set(
    input.cacheRepos
      .filter(
        (record) =>
          record.metadata.role !== 'push-target' &&
          (usedByInstall.has(record.cacheKey) ||
            (record.sourceId !== null && input.sourceIds.has(record.sourceId))),
      )
      .map((record) => record.cacheKey),
  );
  const guarded = await protectedPaths(input, referencedKeys);
  // Protected when something points into the folder, or the folder lies inside
  // something that is pointed at.
  const isProtected = async (folder: string): Promise<boolean> => {
    const real = (await realpathOrNull(folder)) ?? folder;
    return guarded.some(
      (target) =>
        isWithin(folder, target) ||
        isWithin(real, target) ||
        isWithin(target, folder),
    );
  };

  const recordsByPath = new Map<string, CacheRepoRecord>();
  for (const record of input.cacheRepos) {
    recordsByPath.set(comparable(record.basePath), record);
  }

  const plan: CachePrunePlan = { removePaths: [], removeRecords: [] };
  const handled = new Set<string>();

  const pruneFolder = async (
    folder: string,
    record: CacheRepoRecord | undefined,
  ): Promise<void> => {
    handled.add(comparable(folder));
    if (
      input.onlyCacheKeys &&
      (!record || !input.onlyCacheKeys.has(record.cacheKey))
    ) {
      return;
    }
    const referenced = record ? referencedKeys.has(record.cacheKey) : false;
    if (!referenced && !(await isProtected(folder))) {
      plan.removePaths.push(folder);
      if (record) {
        plan.removeRecords.push(record.cacheKey);
      }
      return;
    }
    for (const revision of await childDirectories(path.join(folder, 'r'))) {
      if (!(await isProtected(revision))) {
        plan.removePaths.push(revision);
      }
    }
  };

  for (const folder of await childDirectories(input.reposDir)) {
    const record = recordsByPath.get(comparable(folder));
    const isPushTarget = path.basename(folder).startsWith(PUSH_TARGET_PREFIX);
    if (isPushTarget && input.onlyCacheKeys) {
      continue;
    }
    // A young push checkout may belong to a push or pull that still runs.
    if (isPushTarget && (await isRecent(folder))) {
      handled.add(comparable(folder));
      continue;
    }
    await pruneFolder(folder, record);
  }

  // Records whose folder lies elsewhere (an older cache layout) or is gone.
  for (const record of input.cacheRepos) {
    if (handled.has(comparable(record.basePath))) {
      continue;
    }
    if (input.onlyCacheKeys && !input.onlyCacheKeys.has(record.cacheKey)) {
      continue;
    }
    if (referencedKeys.has(record.cacheKey)) {
      continue;
    }
    const folderExists = await fs
      .lstat(record.basePath)
      .then(() => true)
      .catch(() => false);
    if (folderExists && (await isProtected(record.basePath))) {
      continue;
    }
    if (folderExists) {
      plan.removePaths.push(record.basePath);
    }
    plan.removeRecords.push(record.cacheKey);
  }

  return plan;
}
