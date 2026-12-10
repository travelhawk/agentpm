import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { AgentPmService } from '@agentpm/core';

import { git, initFixtureGitRepo, makeTempDir, writeFile } from './helpers';

const CI_TEST_TIMEOUT = 30_000;

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'AgentPM Tests',
  GIT_AUTHOR_EMAIL: 'tests@example.com',
  GIT_COMMITTER_NAME: 'AgentPM Tests',
  GIT_COMMITTER_EMAIL: 'tests@example.com',
};

const linkType = process.platform === 'win32' ? 'junction' : 'dir';

async function exists(target: string): Promise<boolean> {
  return fs
    .lstat(target)
    .then(() => true)
    .catch(() => false);
}

function skillMd(name: string, body = 'v1'): string {
  return `---\nname: ${name}\ndescription: ${name} skill\n---\n${body}\n`;
}

async function makeSkillRepo(names: string[] = ['alpha']): Promise<string> {
  const repoDir = await makeTempDir('agentpm-prune-repo-');
  for (const name of names) {
    await writeFile(
      path.join(repoDir, 'skills', name, 'SKILL.md'),
      skillMd(name),
    );
  }
  initFixtureGitRepo(repoDir);
  return repoDir;
}

// Every test runs against a fake user home, so the skill folders the prune
// scans (~/.claude/skills, ~/.agents/skills, ~/.codex/skills) are temporary.
let fakeUserHome = '';
const previousHome = process.env.HOME;
const previousUserProfile = process.env.USERPROFILE;

beforeEach(async () => {
  fakeUserHome = await makeTempDir('agentpm-prune-user-home-');
  process.env.HOME = fakeUserHome;
  process.env.USERPROFILE = fakeUserHome;
});

afterEach(() => {
  vi.restoreAllMocks();
  if (previousHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = previousHome;
  }
  if (previousUserProfile === undefined) {
    delete process.env.USERPROFILE;
  } else {
    process.env.USERPROFILE = previousUserProfile;
  }
});

async function makeService(cwd?: string) {
  const homeDir = await makeTempDir('agentpm-prune-home-');
  const projectDir = cwd ?? (await makeTempDir('agentpm-prune-project-'));
  const service = new AgentPmService({
    cwd: projectDir,
    env: { ...GIT_ENV, AGENTPM_HOME: homeDir },
  });
  return {
    service,
    homeDir,
    projectDir,
    reposDir: path.join(homeDir, 'cache', 'repos'),
  };
}

async function listDir(dir: string): Promise<string[]> {
  return (await fs.readdir(dir).catch(() => [])).sort();
}

describe('push target cleanup', () => {
  test(
    'push removes its temporary target checkout after a successful push',
    async () => {
      const remoteDir = await makeTempDir('agentpm-prune-remote-');
      const remoteRepo = path.join(remoteDir, 'skills.git');
      git(remoteDir, 'init', '--bare', remoteRepo);
      const { service, projectDir, reposDir } = await makeService();
      await writeFile(
        path.join(projectDir, '.agents', 'skills', 'skill-a', 'SKILL.md'),
        '# pushed\n',
      );
      try {
        const result = await service.push({
          target: remoteRepo,
          path: 'skill-a',
          message: 'push',
        });
        expect(result.success).toBe(true);
        expect(
          (await listDir(reposDir)).filter((name) =>
            name.startsWith('push-target'),
          ),
        ).toEqual([]);
        expect(
          service.db
            .listCacheRepos()
            .filter((repo) => repo.metadata.role === 'push-target'),
        ).toEqual([]);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'push removes its temporary target checkout when the push fails',
    async () => {
      const missingRemote = path.join(
        await makeTempDir('agentpm-prune-remote-'),
        'missing.git',
      );
      const { service, projectDir, reposDir } = await makeService();
      await writeFile(
        path.join(projectDir, '.agents', 'skills', 'skill-a', 'SKILL.md'),
        '# pushed\n',
      );
      try {
        await expect(
          service.push({ target: missingRemote, path: 'skill-a' }),
        ).rejects.toThrow(/Git push fallback failed/);
        expect(
          (await listDir(reposDir)).filter((name) =>
            name.startsWith('push-target'),
          ),
        ).toEqual([]);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );
});

describe('cache clean', () => {
  test(
    'removes stale push targets, empty caches and unused revisions, but keeps what installs and links use',
    async () => {
      const repoDir = await makeSkillRepo();
      const { service, reposDir } = await makeService();
      try {
        await service.addSource(pathToFileURL(repoDir).href);
        const [install] = await service.install(['alpha'], {
          scope: 'project',
          target: 'generic',
        });
        const cacheDir = path.join(reposDir, install!.cacheKey!.slice(0, 16));
        const liveRevision = path.join(
          cacheDir,
          'r',
          install!.installedRevision!.slice(0, 12),
        );

        // Leftovers of older runs.
        const stalePush = path.join(reposDir, 'push-target_dead', 'worktree');
        await writeFile(path.join(stalePush, 'README.md'), 'old\n');
        const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
        await fs.utimes(
          path.join(reposDir, 'push-target_dead'),
          twoHoursAgo,
          twoHoursAgo,
        );
        // A young one may belong to a push that still runs.
        const runningPush = path.join(reposDir, 'push-target_live');
        await writeFile(path.join(runningPush, 'worktree', 'README.md'), 'x');
        const emptyCache = path.join(reposDir, 'cache_0000000000');
        await fs.mkdir(emptyCache, { recursive: true });
        const oldRevision = path.join(cacheDir, 'r', 'aaaaaaaaaaaa');
        await writeFile(
          path.join(oldRevision, 'skills', 'alpha', 'SKILL.md'),
          'old',
        );
        // An unknown cache folder that a live agent link still points into.
        const linkedCache = path.join(
          reposDir,
          'cache_1111111111',
          'r',
          'bbbbbbbbbbbb',
        );
        await writeFile(
          path.join(linkedCache, 'skills', 'kept', 'SKILL.md'),
          'kept',
        );
        const linkedOther = path.join(
          reposDir,
          'cache_1111111111',
          'r',
          'cccccccccccc',
        );
        await writeFile(path.join(linkedOther, 'SKILL.md'), 'unused');
        await fs.mkdir(path.join(fakeUserHome, '.claude', 'skills'), {
          recursive: true,
        });
        await fs.symlink(
          path.join(linkedCache, 'skills', 'kept'),
          path.join(fakeUserHome, '.claude', 'skills', 'kept'),
          linkType,
        );

        const preview = await service.cleanCache({ dryRun: true });
        expect(preview.dryRun).toBe(true);
        const expected = [
          path.join(reposDir, 'push-target_dead'),
          emptyCache,
          oldRevision,
          linkedOther,
        ].sort();
        expect([...preview.removedPaths].sort()).toEqual(expected);
        for (const removed of expected) {
          expect(await exists(removed)).toBe(true);
        }

        const result = await service.cleanCache();
        expect([...result.removedPaths].sort()).toEqual(expected);
        for (const removed of expected) {
          expect(await exists(removed)).toBe(false);
        }
        expect(await exists(liveRevision)).toBe(true);
        expect(await exists(runningPush)).toBe(true);
        expect(await exists(linkedCache)).toBe(true);
        expect(
          await fs.readFile(
            path.join(fakeUserHome, '.claude', 'skills', 'kept', 'SKILL.md'),
            'utf8',
          ),
        ).toBe('kept');
        expect(service.db.getCacheRepo(install!.cacheKey!)).not.toBeNull();
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'keeps the current checkout of a source that has no installs',
    async () => {
      const repoDir = await makeSkillRepo();
      const { service } = await makeService();
      try {
        await service.addSource(pathToFileURL(repoDir).href);
        await service.install(['alpha'], {
          scope: 'project',
          target: 'generic',
        });
        await service.removeInstall('alpha');
        const [cache] = service.db.listCacheRepos();
        expect(cache).toBeTruthy();

        const result = await service.cleanCache();
        expect(result.removedPaths).toEqual([]);
        expect(
          await exists(
            path.join(
              cache!.basePath,
              'r',
              cache!.currentRevision!.slice(0, 12),
            ),
          ),
        ).toBe(true);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );
});

describe('cache follows removals and updates', () => {
  test(
    'removing a source together with its skills drops its cache',
    async () => {
      const repoDir = await makeSkillRepo();
      const { service } = await makeService();
      try {
        const added = await service.addSource(pathToFileURL(repoDir).href);
        const [install] = await service.install(['alpha'], {
          scope: 'project',
          target: 'generic',
        });
        const basePath = service.db.getCacheRepo(install!.cacheKey!)!.basePath;
        expect(await exists(basePath)).toBe(true);

        await service.removeSource(added.source.id, { installs: 'remove' });

        expect(await exists(basePath)).toBe(false);
        expect(service.db.getCacheRepo(install!.cacheKey!)).toBeNull();
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'removing a source while keeping its skills keeps the checkout they use',
    async () => {
      const repoDir = await makeSkillRepo();
      const { service } = await makeService();
      try {
        const added = await service.addSource(pathToFileURL(repoDir).href);
        const [install] = await service.install(['alpha'], {
          scope: 'project',
          target: 'generic',
        });

        await service.removeSource(added.source.id, { installs: 'keep' });

        expect(await exists(install!.linkTarget)).toBe(true);
        expect(service.db.getCacheRepo(install!.cacheKey!)).not.toBeNull();
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'removing the last skill of a removed source drops the cache',
    async () => {
      const repoDir = await makeSkillRepo();
      const { service } = await makeService();
      try {
        const added = await service.addSource(pathToFileURL(repoDir).href);
        const [install] = await service.install(['alpha'], {
          scope: 'project',
          target: 'generic',
        });
        await service.removeSource(added.source.id, { installs: 'keep' });
        const basePath = service.db.getCacheRepo(install!.cacheKey!)!.basePath;

        await service.removeInstall('alpha');

        expect(await exists(basePath)).toBe(false);
        expect(service.db.getCacheRepo(install!.cacheKey!)).toBeNull();
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'update drops the revision the skill no longer uses',
    async () => {
      const repoDir = await makeSkillRepo();
      const { service } = await makeService();
      try {
        await service.addSource(pathToFileURL(repoDir).href);
        const [install] = await service.install(['alpha'], {
          scope: 'project',
          target: 'generic',
        });
        const basePath = service.db.getCacheRepo(install!.cacheKey!)!.basePath;
        const firstRevision = path.join(
          basePath,
          'r',
          install!.installedRevision!.slice(0, 12),
        );

        await writeFile(
          path.join(repoDir, 'skills', 'alpha', 'SKILL.md'),
          skillMd('alpha', 'v2'),
        );
        git(repoDir, 'commit', '-am', 'second');
        await service.update({ apply: true, yes: true });

        const [updated] = service.db.listInstallsByName('alpha');
        expect(updated!.installedRevision).not.toBe(install!.installedRevision);
        expect(await exists(updated!.linkTarget)).toBe(true);
        expect(await exists(firstRevision)).toBe(false);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );
});

describe('automatic prune is best effort', () => {
  test(
    'remove still succeeds when a cache folder cannot be deleted',
    async () => {
      const repoDir = await makeSkillRepo();
      const { service } = await makeService();
      try {
        await service.addSource(pathToFileURL(repoDir).href);
        const [install] = await service.install(['alpha'], {
          scope: 'project',
          target: 'generic',
        });
        const basePath = service.db.getCacheRepo(install!.cacheKey!)!.basePath;
        const busy = path.join(basePath, 'r', 'aaaaaaaaaaaa');
        await writeFile(path.join(busy, 'SKILL.md'), 'old');
        const realRm = fs.rm.bind(fs);
        vi.spyOn(fs, 'rm').mockImplementation(((
          target: string,
          ...rest: unknown[]
        ) => {
          if (path.resolve(String(target)) === path.resolve(busy)) {
            const error = new Error(
              'EBUSY: resource busy',
            ) as NodeJS.ErrnoException;
            error.code = 'EBUSY';
            return Promise.reject(error);
          }
          return (realRm as (...args: unknown[]) => Promise<void>)(
            target,
            ...rest,
          );
        }) as typeof fs.rm);

        await service.removeInstall('alpha');

        expect(service.db.listInstallsByName('alpha')).toEqual([]);
        expect(await exists(busy)).toBe(true);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );
});

describe('lookup by name does not scan the whole folder', () => {
  // Returns the locked paths a scan tried to read.
  function lockDirectory(locked: string): string[] {
    const touched: string[] = [];
    const realReaddir = fs.readdir.bind(fs);
    vi.spyOn(fs, 'readdir').mockImplementation(((
      target: string,
      ...rest: unknown[]
    ) => {
      if (path.resolve(String(target)).startsWith(locked)) {
        touched.push(String(target));
        const error = new Error(
          `EPERM: operation not permitted, scandir '${String(target)}'`,
        ) as NodeJS.ErrnoException;
        error.code = 'EPERM';
        return Promise.reject(error);
      }
      return (realReaddir as (...args: unknown[]) => Promise<unknown>)(
        target,
        ...rest,
      );
    }) as typeof fs.readdir);
    return touched;
  }

  test(
    'adopt <name> finds a skill in an agent skill folder of the user home',
    async () => {
      const { service, homeDir } = await makeService(fakeUserHome);
      const origin = path.join(fakeUserHome, '.claude', 'skills', 'helper');
      await writeFile(path.join(origin, 'SKILL.md'), skillMd('helper'));
      const locked = path.join(fakeUserHome, 'AppData', 'Locked');
      await fs.mkdir(locked, { recursive: true });
      const touched = lockDirectory(locked);
      try {
        const result = await service.adopt('helper', {
          agents: ['claude'],
          yes: true,
        });
        expect(result.success).toBe(true);
        expect(
          await exists(path.join(homeDir, 'skills', 'helper', 'SKILL.md')),
        ).toBe(true);
        expect((await fs.lstat(origin)).isSymbolicLink()).toBe(true);
        expect(touched).toEqual([]);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'adopt <name> skips folders it cannot read when it has to scan',
    async () => {
      const { service, homeDir, projectDir } = await makeService();
      await writeFile(
        path.join(projectDir, 'tools', 'deep', 'helper', 'SKILL.md'),
        skillMd('helper'),
      );
      const locked = path.join(projectDir, 'Locked');
      await fs.mkdir(locked, { recursive: true });
      lockDirectory(locked);
      try {
        const result = await service.adopt('helper', {
          agents: ['claude'],
          yes: true,
        });
        expect(result.success).toBe(true);
        expect(
          await exists(path.join(homeDir, 'skills', 'helper', 'SKILL.md')),
        ).toBe(true);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'adopt <name> in a project prefers the project copy over one in the user home',
    async () => {
      const { service, homeDir, projectDir } = await makeService();
      const projectCopy = path.join(projectDir, 'tools', 'deep', 'helper');
      await writeFile(
        path.join(projectCopy, 'SKILL.md'),
        skillMd('helper', 'project'),
      );
      const homeCopy = path.join(fakeUserHome, '.claude', 'skills', 'helper');
      await writeFile(
        path.join(homeCopy, 'SKILL.md'),
        skillMd('helper', 'home'),
      );
      try {
        await service.adopt('helper', { agents: ['claude'], yes: true });
        expect(
          await fs.readFile(
            path.join(homeDir, 'skills', 'helper', 'SKILL.md'),
            'utf8',
          ),
        ).toContain('project');
        expect((await fs.lstat(homeCopy)).isSymbolicLink()).toBe(false);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'push <name> --dry-run finds an agent skill without scanning the whole folder',
    async () => {
      const { service } = await makeService(fakeUserHome);
      await writeFile(
        path.join(fakeUserHome, '.claude', 'skills', 'helper', 'SKILL.md'),
        skillMd('helper'),
      );
      const locked = path.join(fakeUserHome, 'AppData', 'Locked');
      await fs.mkdir(locked, { recursive: true });
      const touched = lockDirectory(locked);
      try {
        const result = await service.push({
          target: 'https://example.invalid/skills.git',
          path: 'helper',
          dryRun: true,
        });
        expect(result.entries).toEqual(['skills/helper']);
        expect(touched).toEqual([]);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );
});

describe('hidden folders inside skill folders', () => {
  const TARGET = 'https://example.invalid/skills.git';

  async function seedHidden(root: string): Promise<void> {
    await writeFile(
      path.join(root, '.claude', 'skills', 'helper', 'SKILL.md'),
      skillMd('helper'),
    );
    await writeFile(
      path.join(
        root,
        '.claude',
        'skills',
        '.trash',
        '123-abc',
        'helper',
        'SKILL.md',
      ),
      skillMd('helper', 'old'),
    );
    await writeFile(
      path.join(root, '.codex', 'skills', '.system', 'imagegen', 'SKILL.md'),
      skillMd('imagegen'),
    );
  }

  async function makeGitProject(gitignore: string): Promise<string> {
    const projectDir = await makeTempDir('agentpm-prune-git-project-');
    git(projectDir, 'init', '-q');
    await writeFile(path.join(projectDir, '.gitignore'), gitignore);
    return projectDir;
  }

  // Home skill folders: no .gitignore applies, hidden subfolders are skipped.
  test(
    'push <name> from the user home ignores a hidden copy',
    async () => {
      await seedHidden(fakeUserHome);
      const { service } = await makeService(fakeUserHome);
      try {
        const result = await service.push({
          target: TARGET,
          path: 'helper',
          dryRun: true,
        });
        expect(result.entries).toEqual(['skills/helper']);
        await expect(
          service.push({ target: TARGET, path: 'imagegen', dryRun: true }),
        ).rejects.toThrow(/pushable/);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'push <name> run inside a home skill folder ignores hidden copies',
    async () => {
      await seedHidden(fakeUserHome);
      const claudeSkills = path.join(fakeUserHome, '.claude', 'skills');
      const { service } = await makeService(claudeSkills);
      try {
        const result = await service.push({
          target: TARGET,
          path: 'helper',
          dryRun: true,
        });
        expect(result.entries).toEqual(['skills/helper']);
      } finally {
        service.close();
      }
      const codex = await makeService(
        path.join(fakeUserHome, '.codex', 'skills'),
      );
      try {
        await expect(
          codex.service.push({
            target: TARGET,
            path: 'imagegen',
            dryRun: true,
          }),
        ).rejects.toThrow(/pushable/);
      } finally {
        codex.service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  // Git projects: a hidden folder is skipped only when git ignores it.
  test(
    'push <name> in a git project skips a git-ignored hidden copy',
    async () => {
      const projectDir = await makeGitProject('.trash/\n');
      await seedHidden(projectDir);
      const { service } = await makeService(projectDir);
      try {
        const result = await service.push({
          target: TARGET,
          path: 'helper',
          dryRun: true,
        });
        expect(result.entries).toEqual(['skills/helper']);
        // Not ignored, so it is found.
        const system = await service.push({
          target: TARGET,
          path: 'imagegen',
          dryRun: true,
        });
        expect(system.entries).toEqual(['skills/imagegen']);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'push <name> in a git project finds skills in hidden folders git does not ignore',
    async () => {
      const projectDir = await makeGitProject('node_modules/\n');
      await writeFile(
        path.join(projectDir, '.skills', 'alpha', 'SKILL.md'),
        skillMd('alpha'),
      );
      await writeFile(
        path.join(projectDir, 'skills', '.curated', 'beta', 'SKILL.md'),
        skillMd('beta'),
      );
      await writeFile(
        path.join(
          projectDir,
          '.agents',
          'skills',
          '.team',
          'gamma',
          'SKILL.md',
        ),
        skillMd('gamma'),
      );
      const { service } = await makeService(projectDir);
      try {
        for (const name of ['alpha', 'beta', 'gamma']) {
          const result = await service.push({
            target: TARGET,
            path: name,
            dryRun: true,
          });
          expect(result.entries).toEqual([`skills/${name}`]);
        }
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'adopt <name> in a git project skips a git-ignored hidden copy and finds a non-ignored one',
    async () => {
      const projectDir = await makeGitProject('.trash/\n');
      await writeFile(
        path.join(
          projectDir,
          '.claude',
          'skills',
          '.trash',
          '1',
          'helper',
          'SKILL.md',
        ),
        skillMd('helper'),
      );
      await writeFile(
        path.join(projectDir, 'skills', '.curated', 'beta', 'SKILL.md'),
        skillMd('beta'),
      );
      const { service, homeDir } = await makeService(projectDir);
      try {
        await expect(
          service.adopt('helper', { agents: ['claude'], yes: true }),
        ).rejects.toThrow(/Could not find a skill named "helper"/);
        await service.adopt('beta', { agents: ['claude'], yes: true });
        expect(
          await exists(path.join(homeDir, 'skills', 'beta', 'SKILL.md')),
        ).toBe(true);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'a nested git repository uses its own ignore rules',
    async () => {
      const outer = await makeTempDir('agentpm-prune-outer-');
      const projectDir = path.join(outer, 'proj');
      await fs.mkdir(projectDir, { recursive: true });
      git(projectDir, 'init', '-q');
      await writeFile(path.join(projectDir, '.gitignore'), '.trash/\n');
      await seedHidden(projectDir);
      const { service } = await makeService(outer);
      try {
        const result = await service.push({
          target: TARGET,
          path: 'helper',
          dryRun: true,
        });
        expect(result.entries).toEqual(['skills/helper']);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'installed skills are kept even when the workspace ignores the AgentPM home',
    async () => {
      git(fakeUserHome, 'init', '-q');
      await writeFile(path.join(fakeUserHome, '.gitignore'), '.agentpm/\n');
      const service = new AgentPmService({
        cwd: fakeUserHome,
        env: { ...GIT_ENV, AGENTPM_HOME: path.join(fakeUserHome, '.agentpm') },
      });
      try {
        const added = await service.addSource(
          path.resolve('tests/fixtures/repos/nested-skills'),
        );
        await service.install([added.source.id], {
          scope: 'global',
          target: 'claude',
          skills: ['.curated/openai-docs'],
        });
        const result = await service.push({
          target: TARGET,
          path: 'openai-docs',
          dryRun: true,
        });
        expect(result.entries).toEqual(['skills/openai-docs']);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'push of an explicit hidden path still works',
    async () => {
      const projectDir = await makeGitProject('.curated/\n');
      await writeFile(
        path.join(
          projectDir,
          '.agents',
          'skills',
          '.curated',
          'foo',
          'SKILL.md',
        ),
        skillMd('foo'),
      );
      const { service } = await makeService(projectDir);
      try {
        const plain = await service.push({
          target: TARGET,
          path: '.agents/skills/.curated/foo',
          dryRun: true,
        });
        expect(plain.entries).toEqual(['skills/foo']);
        await writeFile(
          path.join(projectDir, '.agents', 'skills', 'visible', 'SKILL.md'),
          skillMd('visible'),
        );
        const preserved = await service.push({
          target: TARGET,
          path: '.agents/skills/.curated/foo',
          preserveLayout: true,
          dryRun: true,
        });
        expect(preserved.entries).toEqual(['.agents/skills/.curated/foo']);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );
});

// Keep the os import used: the fake home must be what os.homedir() reports.
test('fake user home is active', () => {
  expect(os.homedir()).toBe(fakeUserHome);
});
