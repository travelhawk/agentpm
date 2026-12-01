import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { parseMarketplaceRemoteSource } from '@agentpm/adapters';
import { AgentPmService } from '@agentpm/core';
import { pickLsRemoteRevision, resolveGitRevision } from '@agentpm/git';

import { git, initFixtureGitRepo, makeTempDir, writeFile } from './helpers';

const CI_TEST_TIMEOUT = process.env.CI ? 90_000 : 60_000;

describe('marketplace remote plugin sources', () => {
  test('parses github, url and git-subdir sources', () => {
    expect(
      parseMarketplaceRemoteSource({ source: 'github', repo: 'acme/tools' }),
    ).toEqual({
      locator: 'github:acme/tools',
      ref: null,
      path: '.',
      sourceType: 'github',
    });
    expect(
      parseMarketplaceRemoteSource({
        source: 'url',
        url: 'https://gitlab.com/acme/tools.git',
        ref: 'v1',
      }),
    ).toMatchObject({
      locator: 'https://gitlab.com/acme/tools.git',
      ref: 'v1',
    });
    expect(
      parseMarketplaceRemoteSource({
        source: 'git-subdir',
        url: 'https://github.com/acme/plugins.git',
        path: './plugins/review/',
        ref: 'main',
      }),
    ).toMatchObject({ path: 'plugins/review', ref: 'main' });
    expect(
      parseMarketplaceRemoteSource({
        source: 'url',
        url: 'git@github.com:acme/tools.git',
      }),
    ).toMatchObject({ locator: 'git@github.com:acme/tools.git' });
  });

  test('refuses unknown types, local paths and paths that leave the repo', () => {
    const refused: unknown[] = [
      { source: 'npm', package: 'x' },
      { source: 'url', url: '/home/me/secret' },
      { source: 'url', url: 'C:\\repo' },
      { source: 'url', url: 'http://example.com/acme/tools.git' },
      // `..` in the address could resolve to a folder on this machine.
      { source: 'url', url: 'https://example.invalid/../../victim' },
      { source: 'url', url: 'https://example.com/%2e%2e/victim' },
      { source: 'url', url: 'https://example.com/..' },
      { source: 'url', url: 'git@github.com:../victim' },
      { source: 'github', repo: 'acme/..' },
      { source: 'github', repo: 'not a repo' },
      {
        source: 'git-subdir',
        url: 'https://github.com/acme/plugins.git',
        path: '../../etc',
      },
      {
        source: 'git-subdir',
        url: 'https://github.com/acme/plugins.git',
        path: '/etc',
      },
    ];
    for (const source of refused) {
      expect(parseMarketplaceRemoteSource(source), JSON.stringify(source)).toBeNull();
    }
  });

  test('refuses file:// unless local sources are allowed', () => {
    const source = { source: 'url', url: 'file:///C:/repos/tools' };
    expect(parseMarketplaceRemoteSource(source)).toBeNull();
    expect(
      parseMarketplaceRemoteSource(source, { allowFileUrls: true }),
    ).toMatchObject({ locator: 'file:///C:/repos/tools' });
  });
});

describe('ls-remote revision choice', () => {
  const output = [
    'aaa\tHEAD',
    'bbb\trefs/heads/someone/main',
    'ccc\trefs/heads/main',
    'ddd\trefs/tags/v1',
    'eee\trefs/tags/v1^{}',
  ].join('\n');

  test('takes the exact branch, not a branch that ends in the same name', () => {
    expect(pickLsRemoteRevision(output, 'main')).toBe('ccc');
  });

  test('takes the peeled commit of an annotated tag', () => {
    expect(pickLsRemoteRevision(output, 'v1')).toBe('eee');
  });

  test('takes HEAD for HEAD', () => {
    expect(pickLsRemoteRevision(output, 'HEAD')).toBe('aaa');
  });

  test(
    'resolves an annotated tag of a real repository to its commit',
    async () => {
      const repo = await makeTempDir('agentpm-tag-repo-');
      await writeFile(path.join(repo, 'a.txt'), 'a\n');
      initFixtureGitRepo(repo);
      git(repo, 'tag', '-a', 'v1', '-m', 'v1');
      const commit = git(repo, 'rev-parse', 'HEAD');
      const url = pathToFileURL(repo).href;
      expect(await resolveGitRevision(url, 'v1')).toBe(commit);
      expect(await resolveGitRevision(repo, 'v1')).toBe(commit);
    },
    CI_TEST_TIMEOUT,
  );
});

// Plugin repository:
//   plugins/review   has a plugin.json, pinned by tag in the marketplace
//   plugins/bare     no plugin.json
//   plugins/bare2    no plugin.json
//   README.md        so the repository root works as a plugin folder too
async function makePluginRepo(): Promise<string> {
  const repo = await makeTempDir('agentpm-remote-plugins-');
  await writeFile(
    path.join(repo, 'plugins', 'review', '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'review', version: '1.0.0', description: 'Review' }),
  );
  await writeFile(
    path.join(repo, 'plugins', 'review', 'commands', 'review.md'),
    'Review v1\n',
  );
  await writeFile(
    path.join(repo, 'plugins', 'bare', 'commands', 'bare.md'),
    'Bare v1\n',
  );
  await writeFile(
    path.join(repo, 'plugins', 'bare2', 'commands', 'bare2.md'),
    'Bare2 v1\n',
  );
  await writeFile(path.join(repo, 'commands', 'root.md'), 'Root v1\n');
  initFixtureGitRepo(repo);
  git(repo, 'tag', '-a', 'v1', '-m', 'v1');
  // A branch whose name ends in "/main" and sorts before "main" must not be
  // taken for "main".
  git(repo, 'checkout', '-q', '-b', 'aaa/main');
  await writeFile(
    path.join(repo, 'plugins', 'review', 'commands', 'review.md'),
    'Wrong branch\n',
  );
  git(repo, 'commit', '-qam', 'other branch');
  git(repo, 'checkout', '-q', 'main');
  return repo;
}

async function writeMarketplace(
  repo: string,
  pluginRepo: string,
  reviewRef: string,
): Promise<void> {
  const url = pathToFileURL(pluginRepo).href;
  const subdir = (name: string, ref = 'main') => ({
    name,
    source: { source: 'git-subdir', url, path: `plugins/${name}`, ref },
  });
  await writeFile(
    path.join(repo, '.claude-plugin', 'marketplace.json'),
    JSON.stringify(
      {
        name: 'team-plugins',
        owner: { name: 'Team' },
        plugins: [
          {
            ...subdir('review', reviewRef),
            description: 'Review from another repo',
          },
          subdir('bare'),
          subdir('bare2'),
          { name: 'rooted', source: { source: 'url', url, ref: 'main' } },
          { name: 'from-npm', source: { source: 'npm', package: '@acme/x' } },
        ],
      },
      null,
      2,
    ),
  );
}

async function makeMarketplaceRepo(pluginRepo: string): Promise<string> {
  const repo = await makeTempDir('agentpm-marketplace-');
  await writeMarketplace(repo, pluginRepo, 'v1');
  // A skill with the same name as a remote plugin.
  await writeFile(
    path.join(repo, '.claude', 'skills', 'review', 'SKILL.md'),
    '---\ndescription: Review skill\n---\n\n# review\n',
  );
  initFixtureGitRepo(repo);
  return repo;
}

// Git may check files out with CRLF on Windows.
async function readText(filePath: string): Promise<string> {
  const text = await fs.readFile(filePath, 'utf8');
  return text.split('\r\n').join('\n');
}

async function marketplaceNames(projectDir: string): Promise<string[]> {
  const raw = await readText(
    path.join(
      projectDir,
      '.agentpm',
      'plugins',
      'claude',
      '.claude-plugin',
      'marketplace.json',
    ),
  );
  return (JSON.parse(raw) as { plugins: Array<{ name: string }> }).plugins
    .map((plugin) => plugin.name)
    .sort();
}

describe('installing plugins a marketplace lists from another repository', () => {
  // The fixtures live on disk, so allow file:// plugin sources for these tests.
  beforeAll(() => {
    process.env.AGENTPM_ALLOW_FILE_PLUGIN_SOURCES = '1';
  });
  afterAll(() => {
    delete process.env.AGENTPM_ALLOW_FILE_PLUGIN_SOURCES;
  });

  test(
    'indexes, installs, updates and removes remote marketplace plugins',
    async () => {
      const homeDir = await makeTempDir('agentpm-home-');
      const projectDir = await makeTempDir('agentpm-project-');
      const pluginRepo = await makePluginRepo();
      const marketplaceRepo = await makeMarketplaceRepo(pluginRepo);
      const service = new AgentPmService({
        cwd: projectDir,
        env: { AGENTPM_HOME: homeDir },
      });
      try {
        const added = await service.addSource(marketplaceRepo);
        // 4 remote plugins and 1 skill; npm is reported, not indexed.
        expect(added.indexedEntries).toBe(5);
        expect(added.report?.warnings.join('\n')).toContain('"from-npm"');

        const listed = await service.listSourceEntries(added.source.id);
        const review = listed.entries.find(
          (entry) => entry.name === 'review' && entry.kind === 'plugin',
        );
        expect(review).toMatchObject({
          adapter: 'claude',
          path: 'plugins/review',
          ref: 'v1',
          description: 'Review from another repo',
        });
        expect(review?.repo).toBe(pathToFileURL(pluginRepo).href);

        const install = async (name: string) =>
          (
            await service.install([name], {
              scope: 'project',
              kind: 'plugin',
              yes: true,
            })
          )[0]!;

        const reviewInstall = await install('review');
        expect(reviewInstall.targetPath).toBe(
          path.join(projectDir, '.agentpm', 'plugins', 'claude', 'plugins', 'review'),
        );
        expect(reviewInstall.metadata.marketplacePlugin).toBe(true);
        expect(reviewInstall.contentRef).toBe('v1');

        // Folders without a plugin.json, one after the other, and then the
        // repository root: every link must stay valid after its install.
        const bare = await install('bare');
        const bare2 = await install('bare2');
        const rooted = await install('rooted');
        for (const [record, file, text] of [
          [reviewInstall, 'commands/review.md', 'Review v1\n'],
          [bare, 'commands/bare.md', 'Bare v1\n'],
          [bare2, 'commands/bare2.md', 'Bare2 v1\n'],
          [rooted, 'commands/root.md', 'Root v1\n'],
        ] as const) {
          expect(record.cacheKey).not.toBeNull();
          expect(await readText(path.join(record.targetPath, file))).toBe(text);
        }
        expect(await marketplaceNames(projectDir)).toEqual([
          'bare',
          'bare2',
          'review',
          'rooted',
        ]);

        // A same-name skill keeps its own record next to the plugin.
        await service.install(['review'], {
          scope: 'project',
          kind: 'skill',
          target: 'claude',
          yes: true,
        });
        expect(
          service.listInstalls().filter((item) => item.name === 'review'),
        ).toHaveLength(2);

        // Nothing changed upstream: no update and no false local edits. The
        // annotated tag v1 must resolve to the commit that was installed.
        const idle = await service.previewUpdates({
          names: ['bare', 'bare2', 'rooted'],
        });
        expect(idle.every((preview) => !preview.changed)).toBe(true);
        const reviewIdle = (await service.previewUpdates()).filter(
          (preview) => preview.install.id === reviewInstall.id,
        );
        expect(reviewIdle[0]?.changed).toBe(false);

        await writeFile(
          path.join(pluginRepo, 'plugins', 'review', 'commands', 'review.md'),
          'Review v2\n',
        );
        await writeFile(
          path.join(pluginRepo, 'plugins', 'bare', 'commands', 'bare.md'),
          'Bare v2\n',
        );
        git(pluginRepo, 'commit', '-qam', 'v2');
        git(pluginRepo, 'tag', '-a', 'v2', '-m', 'v2');

        // review is pinned to v1 and stays there; bare follows main.
        await service.update({ apply: true, yes: true });
        const byId = (id: string) =>
          service.listInstalls().find((item) => item.id === id)!;
        expect(
          await readText(path.join(byId(bare.id).targetPath, 'commands', 'bare.md')),
        ).toBe('Bare v2\n');
        expect(
          await readText(
            path.join(byId(reviewInstall.id).targetPath, 'commands', 'review.md'),
          ),
        ).toBe('Review v1\n');

        // The marketplace moves review to v2: refresh, then update follows.
        await writeMarketplace(marketplaceRepo, pluginRepo, 'v2');
        git(marketplaceRepo, 'commit', '-qam', 'review v2');
        await service.refreshSources([added.source.id]);
        const previews = await service.update({ apply: true, yes: true });
        expect(previews.some((preview) => preview.localEdits)).toBe(false);
        expect(byId(reviewInstall.id).contentRef).toBe('v2');
        expect(
          await readText(
            path.join(byId(reviewInstall.id).targetPath, 'commands', 'review.md'),
          ),
        ).toBe('Review v2\n');

        await service.removeInstall('bare');
        expect(await marketplaceNames(projectDir)).toEqual([
          'bare2',
          'review',
          'rooted',
        ]);
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'a one-off install with --from keeps the marketplace ref',
    async () => {
      const homeDir = await makeTempDir('agentpm-home-');
      const projectDir = await makeTempDir('agentpm-project-');
      const pluginRepo = await makePluginRepo();
      const marketplaceRepo = await makeMarketplaceRepo(pluginRepo);
      await writeFile(
        path.join(pluginRepo, 'plugins', 'review', 'commands', 'review.md'),
        'Review v2\n',
      );
      git(pluginRepo, 'commit', '-qam', 'v2 on main');
      const service = new AgentPmService({
        cwd: projectDir,
        env: { AGENTPM_HOME: homeDir },
      });
      try {
        const installs = await service.install([], {
          from: marketplaceRepo,
          skills: ['review', 'bare'],
          kind: 'plugin',
          scope: 'project',
          yes: true,
        });
        const review = installs.find((item) => item.name === 'review')!;
        expect(review.contentRef).toBe('v1');
        expect(review.metadata.marketplacePlugin).toBe(true);
        expect(
          await readText(path.join(review.targetPath, 'commands', 'review.md')),
        ).toBe('Review v1\n');
        const bare = installs.find((item) => item.name === 'bare')!;
        expect(
          await readText(path.join(bare.targetPath, 'commands', 'bare.md')),
        ).toBe('Bare v1\n');
      } finally {
        service.close();
      }
    },
    CI_TEST_TIMEOUT,
  );

  test(
    'file:// plugin sources are skipped without the opt-in',
    async () => {
      delete process.env.AGENTPM_ALLOW_FILE_PLUGIN_SOURCES;
      try {
        const homeDir = await makeTempDir('agentpm-home-');
        const projectDir = await makeTempDir('agentpm-project-');
        const pluginRepo = await makePluginRepo();
        const marketplaceRepo = await makeMarketplaceRepo(pluginRepo);
        const service = new AgentPmService({
          cwd: projectDir,
          env: { AGENTPM_HOME: homeDir },
        });
        try {
          const added = await service.addSource(marketplaceRepo);
          // Only the local skill is left.
          expect(added.indexedEntries).toBe(1);
          expect(added.report?.warnings.join('\n')).toContain(
            'not a remote git address',
          );
        } finally {
          service.close();
        }
      } finally {
        process.env.AGENTPM_ALLOW_FILE_PLUGIN_SOURCES = '1';
      }
    },
    CI_TEST_TIMEOUT,
  );
});
