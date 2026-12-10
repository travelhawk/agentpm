import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { nativeSkillRoot } from '@agentpm/adapters';
import type { AdapterId } from '@agentpm/shared';

// Which skills a workspace scan (`push`, `adopt`) leaves out, looking only at
// hidden folders inside a skill folder:
// - in the user home skill folders (no .gitignore applies there), every
//   hidden subfolder such as `.trash` or Codex's own `.system`;
// - in a git workspace, a hidden folder only when git ignores it.
// Everything else is found as before, and so is a hidden folder the user
// names as the scan root.

const HOME_SKILL_ADAPTERS: AdapterId[] = ['claude', 'generic', 'codex'];

function comparable(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** `child` lies strictly below `parent`. */
function isBelow(parent: string, child: string): boolean {
  const relative = path.relative(comparable(parent), comparable(child));
  return (
    relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  );
}

/**
 * Hidden folders inside a skill folder, between `root` (excluded) and `target`
 * (included): a dot folder that comes after a `skills` segment, such as
 * `.claude/skills/.trash`. The agent folders themselves (`.claude`, `.agents`,
 * `.skills`) are never counted.
 */
function hiddenFoldersBelow(root: string, target: string): string[] {
  if (!isBelow(root, target)) {
    return [];
  }
  const segments = path.relative(root, target).split(path.sep);
  let insideSkills = path.basename(root) === 'skills';
  const result: string[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (insideSkills && segment.startsWith('.')) {
      result.push(path.join(root, ...segments.slice(0, index + 1)));
    }
    if (segment === 'skills') {
      insideSkills = true;
    }
  }
  return result;
}

function inHomeSkillFolder(folder: string): boolean {
  return HOME_SKILL_ADAPTERS.some((adapter) =>
    isBelow(path.join(os.homedir(), nativeSkillRoot(adapter)), folder),
  );
}

/**
 * The folders git ignores. Each folder is checked by the git of its parent
 * folder, so nested repositories and submodules use their own rules, and a
 * folder outside any repository is never ignored.
 */
async function gitIgnoredFolders(
  folders: string[],
  env: NodeJS.ProcessEnv,
): Promise<Set<string>> {
  const byParent = new Map<string, string[]>();
  for (const folder of folders) {
    const parent = path.dirname(folder);
    byParent.set(parent, [...(byParent.get(parent) ?? []), folder]);
  }
  const ignored = new Set<string>();
  for (const [parent, children] of byParent) {
    const names = await gitCheckIgnore(
      parent,
      children.map((child) => `${path.basename(child)}/`),
      env,
    );
    for (const child of children) {
      if (names.has(`${path.basename(child)}/`)) {
        ignored.add(comparable(child));
      }
    }
  }
  return ignored;
}

/** Names (as given) that git ignores in `cwd`. Empty outside git. */
async function gitCheckIgnore(
  cwd: string,
  names: string[],
  env: NodeJS.ProcessEnv,
): Promise<Set<string>> {
  return new Promise((resolve) => {
    const child = spawn('git', ['check-ignore', '--stdin', '-z'], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    // Exit 1 means nothing is ignored, 128 means not a git workspace.
    child.on('error', () => resolve(new Set()));
    child.on('close', (code) => {
      resolve(
        code === 0 ? new Set(stdout.split('\0').filter(Boolean)) : new Set(),
      );
    });
    child.stdin.on('error', () => {});
    child.stdin.end(names.map((name) => `${name}\0`).join(''));
  });
}

/**
 * Drops the items whose folder `pathOf(item)` lies in a hidden folder inside
 * a skill folder below `root` that is either in a home skill folder or
 * ignored by git.
 */
export async function withoutHiddenFolders<T>(
  items: T[],
  pathOf: (item: T) => string,
  root: string,
  env: NodeJS.ProcessEnv = {},
): Promise<T[]> {
  const hiddenByItem = items.map((item) =>
    hiddenFoldersBelow(root, pathOf(item)),
  );
  const toCheck = new Set<string>();
  for (const hidden of hiddenByItem) {
    for (const folder of hidden) {
      if (!inHomeSkillFolder(folder)) {
        toCheck.add(folder);
      }
    }
  }
  const ignored = await gitIgnoredFolders([...toCheck], env);
  return items.filter((_, index) =>
    hiddenByItem[index]!.every(
      (folder) =>
        !inHomeSkillFolder(folder) && !ignored.has(comparable(folder)),
    ),
  );
}
