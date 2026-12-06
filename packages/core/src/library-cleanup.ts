import { promises as fs } from 'node:fs';
import path from 'node:path';

import { nativeSkillRoot } from '@agentpm/adapters';
import { copyTreeVerbatim, ensureDir, realpathOrNull } from '@agentpm/fs';
import { AgentPmError, nowIso, type AdapterId, type InstallRecord } from '@agentpm/shared';

const ADAPTERS: AdapterId[] = ['codex', 'claude', 'generic'];

// A library folder is a real folder directly inside the skill library. Nothing
// else is ever deleted here: not a link, not a local source, not a push target.

// `adopt` leaves a link at the original folder. Outside the agent skill folders
// it has no install record, so its path is stored here.
const originsFile = (homeDir: string) =>
  path.join(homeDir, 'library-origins.json');

export async function readOriginLinks(homeDir: string): Promise<string[]> {
  const raw = await fs.readFile(originsFile(homeDir), 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return '[]';
      }
      throw error;
    },
  );
  let links: unknown;
  try {
    links = JSON.parse(raw);
  } catch {
    links = null;
  }
  // Never read a broken file as empty: that would drop the protection.
  if (!Array.isArray(links) || !links.every((l) => typeof l === 'string')) {
    throw new AgentPmError(
      `${originsFile(homeDir)} is not a JSON list of paths. Fix or delete it, then run the command again.`,
    );
  }
  return links;
}

export async function recordOriginLink(
  homeDir: string,
  linkPath: string,
): Promise<void> {
  const links = new Set(await readOriginLinks(homeDir));
  links.add(path.resolve(linkPath));
  await ensureDir(homeDir);
  await fs.writeFile(
    originsFile(homeDir),
    `${JSON.stringify([...links], null, 2)}\n`,
    'utf8',
  );
}

/** The library folder `target` lies in, or null when it is outside the library. */
export async function libraryFolderOf(
  libraryDir: string,
  target: string,
): Promise<string | null> {
  const name = path
    .relative(path.resolve(libraryDir), path.resolve(target))
    .split(path.sep)[0];
  if (!name || name.startsWith('.') || path.isAbsolute(name)) {
    return null;
  }
  const folder = path.join(path.resolve(libraryDir), name);
  const stats = await fs.lstat(folder).catch(() => null);
  return stats?.isDirectory() ? folder : null;
}

export async function listLibraryFolders(libraryDir: string): Promise<string[]> {
  const entries = await fs
    .readdir(libraryDir, { withFileTypes: true })
    .catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => path.join(path.resolve(libraryDir), entry.name))
    .sort();
}

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Everything that still uses a library folder: install records of any agent,
 * scope or workspace, and links in agent skill folders that have no record.
 */
export async function findLibraryUsers(
  folder: string,
  installs: InstallRecord[],
  scopeRoots: string[],
  originLinks: string[],
): Promise<string[]> {
  const realFolder = (await realpathOrNull(folder)) ?? folder;
  const pointsInside = async (target: string): Promise<boolean> => {
    const real = await realpathOrNull(target);
    return (
      isInside(folder, path.resolve(target)) ||
      (real !== null && isInside(realFolder, real))
    );
  };

  const users = new Map<string, string>();
  for (const install of installs) {
    if (
      (await pointsInside(install.linkTarget)) ||
      (install.contentKind === 'local' &&
        (await pointsInside(install.contentLocator)))
    ) {
      users.set(
        path.resolve(install.targetPath),
        `${install.adapter} (${install.scope}): ${install.targetPath}`,
      );
    }
  }

  const roots = new Set(
    [...scopeRoots, ...installs.map((install) => install.scopeRoot)].map(
      (root) => path.resolve(root),
    ),
  );
  for (const root of roots) {
    for (const adapter of ADAPTERS) {
      const skillsDir = path.join(root, nativeSkillRoot(adapter));
      const entries = await fs
        .readdir(skillsDir, { withFileTypes: true })
        .catch(() => []);
      for (const entry of entries) {
        const linkPath = path.join(skillsDir, entry.name);
        // Not only links: the skills folder itself may be a link to the library.
        if (
          !users.has(linkPath) &&
          (await pointsInside(linkPath))
        ) {
          users.set(linkPath, `no install record: ${linkPath}`);
        }
      }
    }
  }
  // Older `adopt` runs stored no origin. `<root>/skills` is the usual layout of
  // a skills repository, so look there as well.
  const repoLinks: string[] = [];
  for (const root of roots) {
    const skillsDir = path.join(root, 'skills');
    if ((await realpathOrNull(skillsDir)) === path.dirname(realFolder)) {
      continue; // the library itself
    }
    const names = await fs.readdir(skillsDir).catch(() => []);
    repoLinks.push(...names.map((name) => path.join(skillsDir, name)));
  }
  for (const linkPath of [...originLinks, ...repoLinks]) {
    const stats = await fs.lstat(linkPath).catch(() => null);
    if (
      stats?.isSymbolicLink() &&
      !users.has(linkPath) &&
      (await pointsInside(linkPath))
    ) {
      users.set(linkPath, `adopted folder: ${linkPath}`);
    }
  }
  return [...users.values()];
}

/** Copies the folder to the backups folder, then deletes it. Returns the copy. */
export async function backupAndDeleteLibraryFolder(
  folder: string,
  backupsDir: string,
): Promise<string> {
  await ensureDir(backupsDir);
  const stamp = nowIso().replace(/[:.]/g, '-');
  const backupPath = await fs.mkdtemp(
    path.join(backupsDir, `${path.basename(folder)}-${stamp}-`),
  );
  await copyTreeVerbatim(folder, backupPath);
  await fs.rm(folder, { recursive: true, force: true });
  return backupPath;
}
