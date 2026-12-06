import { promises as fs } from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { AgentPmService } from '@agentpm/core';

import { makeTempDir, writeFile } from './helpers';

async function exists(target: string): Promise<boolean> {
  return (await fs.lstat(target).catch(() => null)) !== null;
}

async function setup(agents: Array<'claude' | 'codex'>) {
  const project = await makeTempDir('agentpm-rm-project-');
  const home = await makeTempDir('agentpm-rm-home-');
  const origin = path.join(project, '.claude', 'skills', 'my-skill');
  await writeFile(path.join(origin, 'SKILL.md'), '# mine\n');
  const service = new AgentPmService({
    cwd: project,
    env: { AGENTPM_HOME: home },
  });
  const adopted = await service.adopt(origin, { agents, yes: true });
  return { project, home, service, library: adopted.libraryPath };
}

describe('removing library skills', () => {
  test('the last install deletes the library folder after a backup', async () => {
    const { home, service, library } = await setup(['claude']);
    try {
      const removed = await service.removeInstall('my-skill');
      expect(removed.library?.deleted).toBe(true);
      expect(await exists(library)).toBe(false);
      const backup = removed.library!.backupPath!;
      expect(path.dirname(backup)).toBe(path.join(home, 'backups'));
      expect(await fs.readFile(path.join(backup, 'SKILL.md'), 'utf8')).toBe(
        '# mine\n',
      );
    } finally {
      service.close();
    }
  });

  test('a shared install keeps the folder and says who uses it', async () => {
    const { service, library } = await setup(['claude', 'codex']);
    try {
      const first = await service.removeInstall('my-skill', {
        adapter: 'claude',
      });
      expect(first.library?.deleted).toBe(false);
      expect(first.library?.usedBy).toHaveLength(1);
      expect(first.library?.usedBy?.[0]).toContain('codex');
      expect(await exists(library)).toBe(true);

      const last = await service.removeInstall('my-skill', {
        adapter: 'codex',
      });
      expect(last.library?.deleted).toBe(true);
      expect(await exists(library)).toBe(false);
    } finally {
      service.close();
    }
  });

  test('a link without an install record also keeps the folder', async () => {
    const { project, service, library } = await setup(['claude']);
    try {
      const manual = path.join(project, '.agents', 'skills', 'renamed');
      await fs.mkdir(path.dirname(manual), { recursive: true });
      await fs.symlink(library, manual, 'junction');
      const removed = await service.removeInstall('my-skill');
      expect(removed.library?.deleted).toBe(false);
      expect(await exists(library)).toBe(true);
    } finally {
      service.close();
    }
  });

  test('a local source outside the library is never deleted', async () => {
    const project = await makeTempDir('agentpm-rm-project-');
    const sourceDir = await makeTempDir('agentpm-rm-source-');
    const skill = path.join(sourceDir, 'skills', 'local-skill', 'SKILL.md');
    await writeFile(skill, '# local\n');
    const service = new AgentPmService({
      cwd: project,
      env: { AGENTPM_HOME: await makeTempDir('agentpm-rm-home-') },
    });
    try {
      const { source } = await service.addSource(sourceDir);
      await service.install(['local-skill'], {
        from: source.id,
        target: 'claude',
        scope: 'project',
        yes: true,
      });
      const removed = await service.removeInstall('local-skill');
      expect(removed.library).toBeUndefined();
      expect(await exists(skill)).toBe(true);
    } finally {
      service.close();
    }
  });

  test('a link inside the library to a foreign folder is left alone', async () => {
    const home = await makeTempDir('agentpm-rm-home-');
    const foreign = await makeTempDir('agentpm-rm-foreign-');
    await writeFile(path.join(foreign, 'SKILL.md'), '# foreign\n');
    await fs.mkdir(path.join(home, 'skills'), { recursive: true });
    await fs.symlink(foreign, path.join(home, 'skills', 'linked'), 'junction');
    const service = new AgentPmService({
      cwd: await makeTempDir('agentpm-rm-project-'),
      env: { AGENTPM_HOME: home },
    });
    try {
      const issues = await service.doctor();
      expect(issues.filter((i) => i.code === 'library-orphan')).toEqual([]);
      const results = await service.applyDoctorFixes([
        { code: 'remove-library-folder', path: foreign, description: '' },
      ]);
      expect(results[0]?.applied).toBe(false);
      expect(await exists(path.join(foreign, 'SKILL.md'))).toBe(true);
    } finally {
      service.close();
    }
  });

  test('doctor reports orphans and fixes them with a backup', async () => {
    const { home, service, library } = await setup(['claude']);
    const orphan = path.join(home, 'skills', 'orphan');
    await writeFile(path.join(orphan, 'SKILL.md'), '# orphan\n');
    try {
      const issues = await service.doctor();
      expect(
        issues.filter((i) => i.code === 'library-orphan').map((i) => i.path),
      ).toEqual([orphan]);

      const [result] = await service.applyDoctorFixes(
        await service.planDoctorFixes(issues),
      );
      expect(result?.applied).toBe(true);
      expect(await exists(orphan)).toBe(false);
      expect(await exists(library)).toBe(true);
      expect(
        await fs.readFile(path.join(result!.backupPath!, 'SKILL.md'), 'utf8'),
      ).toBe('# orphan\n');
    } finally {
      service.close();
    }
  });

  test('an adopted folder outside the agent folders keeps the library', async () => {
    const project = await makeTempDir('agentpm-rm-project-');
    const origin = path.join(project, 'skills', 'repo-skill');
    await writeFile(path.join(origin, 'SKILL.md'), '# repo\n');
    const service = new AgentPmService({
      cwd: project,
      env: { AGENTPM_HOME: await makeTempDir('agentpm-rm-home-') },
    });
    try {
      await service.adopt(origin, { agents: ['claude'], yes: true });
      let removed;
      for (const install of service.listInstalls()) {
        removed = await service.removeInstall('repo-skill', {
          targetPath: install.targetPath,
        });
      }
      expect(removed?.library?.deleted).toBe(false);
      expect(await exists(path.join(origin, 'SKILL.md'))).toBe(true);
      const issues = await service.doctor();
      expect(issues.filter((i) => i.code === 'library-orphan')).toEqual([]);
    } finally {
      service.close();
    }
  });

  test('a manual link in the removed workspace is seen from elsewhere', async () => {
    const { project, home, service, library } = await setup(['claude']);
    service.close();
    const manual = path.join(project, '.agents', 'skills', 'renamed');
    await fs.mkdir(path.dirname(manual), { recursive: true });
    await fs.symlink(library, manual, 'junction');
    const elsewhere = new AgentPmService({
      cwd: await makeTempDir('agentpm-rm-other-'),
      env: { AGENTPM_HOME: home },
    });
    try {
      const removed = await elsewhere.removeInstall('my-skill');
      expect(removed.library?.deleted).toBe(false);
    } finally {
      elsewhere.close();
    }
  });

  test('a skills folder linked to the library counts as use', async () => {
    const project = await makeTempDir('agentpm-rm-project-');
    const home = await makeTempDir('agentpm-rm-home-');
    await writeFile(path.join(home, 'skills', 'used', 'SKILL.md'), '# used\n');
    await fs.mkdir(path.join(project, '.claude'), { recursive: true });
    await fs.symlink(
      path.join(home, 'skills'),
      path.join(project, '.claude', 'skills'),
      'junction',
    );
    const service = new AgentPmService({
      cwd: project,
      env: { AGENTPM_HOME: home },
    });
    try {
      const issues = await service.doctor();
      expect(issues.filter((i) => i.code === 'library-orphan')).toEqual([]);
    } finally {
      service.close();
    }
  });

  test('source remove deletes the library folder and reports the backup', async () => {
    const { service, library } = await setup(['claude', 'codex']);
    try {
      const source = service
        .listSources()
        .find((s) => s.displayName === 'AgentPM skill library')!;
      const result = await service.removeSource(source.id, {
        installs: 'remove',
      });
      expect(result.removedInstalls.at(-1)?.library?.backupPath).toBeTruthy();
      expect(await exists(library)).toBe(false);
    } finally {
      service.close();
    }
  });

  test('a broken origins file stops remove before anything changes', async () => {
    const { project, home, service, library } = await setup(['claude']);
    try {
      await fs.writeFile(path.join(home, 'library-origins.json'), '{');
      await expect(service.removeInstall('my-skill')).rejects.toThrow(
        'library-origins.json',
      );
      expect(service.listInstalls()).toHaveLength(1);
      expect(await exists(library)).toBe(true);
      expect(
        await exists(path.join(project, '.claude', 'skills', 'my-skill')),
      ).toBe(true);
    } finally {
      service.close();
    }
  });

  test('adopt through a folder linked to the library deletes nothing', async () => {
    const project = await makeTempDir('agentpm-rm-project-');
    const home = await makeTempDir('agentpm-rm-home-');
    const skill = path.join(home, 'skills', 'used', 'SKILL.md');
    await writeFile(skill, '# used\n');
    await fs.mkdir(path.join(project, '.claude'), { recursive: true });
    const linked = path.join(project, '.claude', 'skills');
    await fs.symlink(path.join(home, 'skills'), linked, 'junction');
    const service = new AgentPmService({
      cwd: project,
      env: { AGENTPM_HOME: home },
    });
    try {
      await expect(
        service.adopt(path.join(linked, 'used'), { yes: true }),
      ).rejects.toThrow('already is the library copy');
      expect(await fs.readFile(skill, 'utf8')).toBe('# used\n');
    } finally {
      service.close();
    }
  });
});
