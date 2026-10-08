import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import {
  installAllGuidance,
  installGuidance,
  listBundledSkills,
  resolveDestination,
  uninstallAllGuidance,
  uninstallGuidance,
  type GuidanceClient,
  type GuidanceScope,
} from '../guidance-installer.js';

const skillsRoot = new URL('../../skills/', import.meta.url).pathname;
const roots: string[] = [];

const EXPECTED_SKILLS = [
  'arch-agent-guide',
  'arch-context-budget',
  'arch-eval-catalog',
  'arch-experience-contract',
  'arch-explain-session',
  'arch-knowledge-search',
  'arch-latency-cost',
  'arch-platform',
  'arch-release-check',
  'arch-tool-design',
  'arch-topology',
  'arch-voice-design',
  'arch-workflow-design',
];

const TARGETS: ReadonlyArray<{ client: GuidanceClient; scope: GuidanceScope }> = [
  { client: 'codex', scope: 'user' },
  { client: 'codex', scope: 'project' },
  { client: 'claude', scope: 'user' },
  { client: 'claude', scope: 'project' },
];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('bundled Arch guidance skill set', () => {
  it('bundles the router, every task skill and the platform skill', async () => {
    expect(await listBundledSkills(skillsRoot)).toEqual(EXPECTED_SKILLS);
  });

  for (const skill of EXPECTED_SKILLS) {
    it(`${skill} is a well-formed, public-safe skill`, async () => {
      const directory = join(skillsRoot, skill);
      const body = await readFile(join(directory, 'SKILL.md'), 'utf8');
      const frontmatter = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(body);
      expect(frontmatter?.[1]).toBe(skill);
      expect(frontmatter?.[2].length).toBeGreaterThan(80);
      expect(frontmatter?.[2].length).toBeLessThanOrEqual(1024);
      expect(await readFile(join(directory, 'agents', 'openai.yaml'), 'utf8')).toMatch(
        /^interface:\n {2}display_name: .+\n {2}short_description: .+\n {2}default_prompt: .+\n$/,
      );

      for (const [, target] of body.matchAll(/\]\((references\/[^)]+)\)/g)) {
        await expect(readFile(join(directory, target), 'utf8')).resolves.toBeTruthy();
      }

      for (const file of await listFiles(directory)) {
        const text = await readFile(join(directory, file), 'utf8');
        expect(text, `${skill}/${file}`).not.toMatch(CUSTOMER_IDENTIFIERS);
        expect(text, `${skill}/${file}`).not.toMatch(/\bABLP-\d+/);
      }
    });
  }

  it('routes to every task skill from the guide', async () => {
    const guide = await readFile(join(skillsRoot, 'arch-agent-guide', 'SKILL.md'), 'utf8');
    for (const skill of EXPECTED_SKILLS.filter((name) => name !== 'arch-agent-guide')) {
      expect(guide).toContain(`\`${skill}\``);
    }
  });

  it('gives every task skill a plain-language output contract', async () => {
    for (const skill of EXPECTED_SKILLS.filter(
      (name) => name !== 'arch-agent-guide' && name !== 'arch-platform',
    )) {
      const body = await readFile(join(skillsRoot, skill, 'SKILL.md'), 'utf8');
      expect(body, skill).toContain('## Output contract');
      expect(body, skill).toMatch(/[Gg]lossary/);
    }
  });
});

describe('Arch guidance skill-set installer', () => {
  for (const { client, scope } of TARGETS) {
    it(`installs, reinstalls and uninstalls every skill for ${client}/${scope}`, async () => {
      const root = await temporaryRoot();
      const options = { client, scope, userRoot: root, projectRoot: root, skillsRoot };

      const installed = await installAllGuidance(options);
      expect(installed).toEqual(
        await Promise.all(
          EXPECTED_SKILLS.map((skill) => resolveDestination({ ...options, skill })),
        ),
      );
      for (const destination of installed) {
        expect(await readFile(join(destination, 'SKILL.md'), 'utf8')).toMatch(/^---\nname: /);
        expect(
          JSON.parse(await readFile(join(destination, '.arch-mcp-guidance.json'), 'utf8')),
        ).toMatchObject({ schemaVersion: 1, client, scope });
      }
      expect(
        await readFile(join(installed[1], 'references', 'context-limits.md'), 'utf8'),
      ).toContain('COMPACTED FOR CHAT HISTORY');

      expect(await installAllGuidance(options)).toEqual(installed);
      expect((await uninstallAllGuidance(options)).removed).toEqual(installed);
      for (const destination of installed) {
        await expect(readdir(destination)).rejects.toMatchObject({ code: 'ENOENT' });
      }
    });
  }

  it('adds the new skills next to an existing arch-platform install', async () => {
    const root = await temporaryRoot();
    const options = { client: 'claude' as const, scope: 'user' as const, userRoot: root };
    const platform = await installGuidance(options);
    const before = await readFile(join(platform, '.arch-mcp-guidance.json'), 'utf8');

    const installed = await installAllGuidance({ ...options, skillsRoot });
    expect(installed).toContain(platform);
    expect(installed).toHaveLength(EXPECTED_SKILLS.length);
    expect(await readFile(join(platform, '.arch-mcp-guidance.json'), 'utf8')).toBe(before);

    expect(await uninstallGuidance({ ...options, skill: 'arch-voice-design' })).toBe(
      join(root, 'skills', 'arch-voice-design'),
    );
    expect((await uninstallAllGuidance({ ...options, skillsRoot })).removed).toHaveLength(
      EXPECTED_SKILLS.length - 1,
    );
  });

  it('installs and uninstalls only the requested skills', async () => {
    const root = await temporaryRoot();
    const options = {
      client: 'codex' as const,
      scope: 'project' as const,
      projectRoot: root,
      skillsRoot,
    };
    const installed = await installAllGuidance({
      ...options,
      skills: ['arch-explain-session', 'arch-agent-guide', 'arch-explain-session'],
    });
    expect(installed).toEqual([
      join(root, '.codex', 'skills', 'arch-agent-guide'),
      join(root, '.codex', 'skills', 'arch-explain-session'),
    ]);
    expect((await readdir(join(root, '.codex', 'skills'))).sort()).toEqual([
      'arch-agent-guide',
      'arch-explain-session',
    ]);

    await expect(installAllGuidance({ ...options, skills: ['arch-unknown'] })).rejects.toThrow(
      /Unknown Arch guidance skill: arch-unknown/,
    );
    await expect(resolveDestination({ ...options, skill: '../outside' as string })).rejects.toThrow(
      /Invalid Arch guidance skill name/,
    );

    expect(
      (await uninstallAllGuidance({ ...options, skills: ['arch-agent-guide'] })).removed,
    ).toEqual([join(root, '.codex', 'skills', 'arch-agent-guide')]);
    expect((await uninstallAllGuidance(options)).removed).toEqual([
      join(root, '.codex', 'skills', 'arch-explain-session'),
    ]);
    await expect(uninstallAllGuidance(options)).rejects.toThrow(
      /No Arch guidance is installed for codex\/project/,
    );
  });

  it('refuses the whole install when any skill is unmanaged, writing nothing', async () => {
    const root = await temporaryRoot();
    const options = {
      client: 'claude' as const,
      scope: 'project' as const,
      projectRoot: root,
      skillsRoot,
    };
    const unmanaged = join(root, '.claude', 'skills', 'arch-topology');
    await mkdir(unmanaged, { recursive: true });
    await writeFile(join(unmanaged, 'SKILL.md'), 'my own topology notes');

    await expect(installAllGuidance(options)).rejects.toThrow(/not owned by Arch/);
    expect(await readdir(join(root, '.claude', 'skills'))).toEqual(['arch-topology']);
    expect(await readFile(join(unmanaged, 'SKILL.md'), 'utf8')).toBe('my own topology notes');
  });

  it('upgrades an unmodified install from an earlier version in place', async () => {
    const root = await temporaryRoot();
    const olderSkills = join(await temporaryRoot(), 'skills');
    await cp(skillsRoot, olderSkills, { recursive: true });
    await writeFile(
      join(olderSkills, 'arch-topology', 'SKILL.md'),
      '---\nname: arch-topology\n---\nold',
    );
    await writeFile(join(olderSkills, 'arch-topology', 'references', 'retired.md'), 'old note');
    const options = { client: 'codex' as const, scope: 'user' as const, userRoot: root };
    const destination = await installGuidance({
      ...options,
      skill: 'arch-topology',
      sourceRoot: join(olderSkills, 'arch-topology'),
    });
    const manifestPath = join(destination, '.arch-mcp-guidance.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    await writeFile(manifestPath, JSON.stringify({ ...manifest, packageVersion: '0.0.1' }));

    const installed = await installAllGuidance({ ...options, skillsRoot });
    expect(installed).toHaveLength(EXPECTED_SKILLS.length);
    expect(await readFile(join(destination, 'SKILL.md'), 'utf8')).toBe(
      await readFile(join(skillsRoot, 'arch-topology', 'SKILL.md'), 'utf8'),
    );
    await expect(readFile(join(destination, 'references', 'retired.md'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(JSON.parse(await readFile(manifestPath, 'utf8')).packageVersion).not.toBe('0.0.1');
    expect((await stat(destination)).mode & 0o777).toBe(0o755);
    expect((await readdir(root)).filter((name) => name.startsWith('.arch-guidance'))).toEqual([]);
    expect(await installAllGuidance({ ...options, skillsRoot })).toEqual(installed);
  });

  it('refuses to upgrade modified, foreign-file or foreign-owner installs, changing nothing', async () => {
    const olderSkills = join(await temporaryRoot(), 'skills');
    await cp(skillsRoot, olderSkills, { recursive: true });
    await writeFile(
      join(olderSkills, 'arch-topology', 'SKILL.md'),
      '---\nname: arch-topology\n---\nold',
    );
    const cases: Array<{
      readonly change: (destination: string) => Promise<void>;
      readonly error: RegExp;
    }> = [
      {
        change: (destination) => writeFile(join(destination, 'SKILL.md'), 'my edits'),
        error: /Refusing modified guidance file/,
      },
      {
        change: (destination) => rm(join(destination, 'agents', 'openai.yaml')),
        error: /Refusing modified guidance file .*\(missing\)/,
      },
      {
        change: (destination) => writeFile(join(destination, 'references', 'mine.md'), 'notes'),
        error: /references\/mine\.md was not installed by Arch/,
      },
      {
        change: (destination) => mkdir(join(destination, 'references', 'my-drafts')),
        error: /references\/my-drafts was not installed by Arch/,
      },
      {
        change: async (destination) => {
          await rm(join(destination, 'agents', 'openai.yaml'));
          await mkdir(join(destination, 'agents', 'openai.yaml'));
        },
        error: /Refusing modified guidance file .*\(now a directory\)/,
      },
      {
        change: async (destination) => {
          const manifestPath = join(destination, '.arch-mcp-guidance.json');
          const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
          await writeFile(manifestPath, JSON.stringify({ ...manifest, scope: 'project' }));
        },
        error: /ownership does not match codex\/user/,
      },
    ];
    for (const { change, error } of cases) {
      const root = await temporaryRoot();
      const options = { client: 'codex' as const, scope: 'user' as const, userRoot: root };
      const destination = await installGuidance({
        ...options,
        skill: 'arch-topology',
        sourceRoot: join(olderSkills, 'arch-topology'),
      });
      await change(destination);
      const before = await snapshot(root);

      await expect(installAllGuidance({ ...options, skillsRoot })).rejects.toThrow(error);
      expect(await snapshot(root)).toEqual(before);
    }
  });

  it.skipIf(process.getuid?.() === 0)(
    'cleans up when the previous version cannot be moved aside, changing nothing',
    async () => {
      const root = await temporaryRoot();
      const options = { client: 'codex' as const, scope: 'user' as const, userRoot: root };
      const olderSkills = await olderCopy();
      await installGuidance({
        ...options,
        skill: 'arch-topology',
        sourceRoot: join(olderSkills, 'arch-topology'),
      });
      const before = await snapshot(root);
      const skillsDirectory = join(root, 'skills');
      try {
        await expect(
          installAllGuidance({
            ...options,
            skillsRoot,
            skills: ['arch-topology'],
            onBeforeWrite: () => chmod(skillsDirectory, 0o555),
          }),
        ).rejects.toThrow(/EACCES|EPERM/);
      } finally {
        await chmod(skillsDirectory, 0o755);
      }
      expect(await snapshot(root)).toEqual(before);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'warns, without failing, when a replaced version cannot be deleted afterwards',
    async () => {
      const root = await temporaryRoot();
      const options = { client: 'claude' as const, scope: 'user' as const, userRoot: root };
      const olderSkills = await olderCopy();
      for (const skill of ['arch-agent-guide', 'arch-topology']) {
        await installGuidance({ ...options, skill, sourceRoot: join(olderSkills, skill) });
      }
      await writeFile(join(root, 'skills', 'arch-topology', '.DS_Store'), 'finder metadata');
      const warnings: string[] = [];
      const locked: string[] = [];
      try {
        const installed = await installAllGuidance({
          ...options,
          skillsRoot,
          skills: ['arch-agent-guide', 'arch-topology'],
          onWarning: (message) => warnings.push(message),
          onBeforeWrite: async (destination) => {
            if (!destination.endsWith('arch-topology')) return;
            for (const name of await readdir(root)) {
              if (!name.startsWith('.arch-guidance.old-')) continue;
              locked.push(join(root, name));
              await chmod(join(root, name), 0o500);
            }
          },
        });
        expect(installed).toHaveLength(2);
      } finally {
        await Promise.all(locked.map((path) => chmod(path, 0o755)));
      }
      expect(locked).toHaveLength(1);
      expect(warnings).toEqual([expect.stringContaining(locked[0])]);
      for (const skill of ['arch-agent-guide', 'arch-topology']) {
        expect(await readFile(join(root, 'skills', skill, 'SKILL.md'), 'utf8')).toBe(
          await readFile(join(skillsRoot, skill, 'SKILL.md'), 'utf8'),
        );
      }
      expect((await uninstallAllGuidance({ ...options, skillsRoot })).removed).toHaveLength(2);
      expect(await readdir(join(root, 'skills'))).toEqual([]);
    },
  );

  it('removes OS metadata only from Arch-only folders and never touches user folders', async () => {
    const root = await temporaryRoot();
    const options = {
      client: 'claude' as const,
      scope: 'user' as const,
      userRoot: root,
      skillsRoot,
    };
    const [clean, kept] = await installAllGuidance({
      ...options,
      skills: ['arch-explain-session', 'arch-topology'],
    });
    for (const destination of [clean, kept]) {
      await writeFile(join(destination, '.DS_Store'), 'finder');
      await writeFile(join(destination, 'references', 'Thumbs.db'), 'explorer');
    }
    await mkdir(join(kept, 'mine'));
    await writeFile(join(kept, 'mine', 'desktop.ini'), 'USER DATA');
    await writeFile(join(kept, 'mine', 'keep.md'), 'notes');

    const result = await uninstallAllGuidance(options);
    expect(result.removed).toEqual([clean, kept]);
    await expect(readdir(clean)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readdir(kept)).sort()).toEqual(['.DS_Store', 'mine']);
    expect(await readFile(join(kept, 'mine', 'desktop.ini'), 'utf8')).toBe('USER DATA');
    expect(await readFile(join(kept, 'mine', 'keep.md'), 'utf8')).toBe('notes');
  });

  // Root ignores file permissions, so this scenario cannot fail when the suite runs as root.
  it.skipIf(process.getuid?.() === 0)(
    'never reads user folders, so an unreadable one cannot break an uninstall',
    async () => {
      const root = await temporaryRoot();
      const options = {
        client: 'codex' as const,
        scope: 'user' as const,
        userRoot: root,
        skillsRoot,
      };
      const installed = await installAllGuidance({
        ...options,
        skills: ['arch-agent-guide', 'arch-topology'],
      });
      const unreadable = join(installed[1], 'private');
      await mkdir(unreadable);
      await writeFile(join(unreadable, 'secret.md'), 'mine');
      await chmod(unreadable, 0o000);
      try {
        expect((await uninstallAllGuidance(options)).removed).toEqual(installed);
      } finally {
        await chmod(unreadable, 0o755);
      }
      await expect(readdir(installed[0])).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readdir(installed[1])).toEqual(['private']);
      expect(await readFile(join(unreadable, 'secret.md'), 'utf8')).toBe('mine');
    },
  );

  it('handles deeply nested owned folders without touching user content', async () => {
    const skills = await nestedSkills();
    const root = await temporaryRoot();
    const warnings: string[] = [];
    const options = {
      client: 'claude' as const,
      scope: 'user' as const,
      userRoot: root,
      skillsRoot: skills,
      onWarning: (message: string) => warnings.push(message),
    };
    const [first, second] = await installAllGuidance(options);

    await rm(join(second, 'a', 'b'), { recursive: true });
    await writeFile(join(second, 'a', 'b'), 'a file where a folder was');
    await expect(uninstallAllGuidance(options)).rejects.toThrow(/a parent folder is now a file/);
    expect(await readFile(join(first, 'a', 'x.md'), 'utf8')).toBe('x');

    await rm(join(second, 'a', 'b'));
    await mkdir(join(second, 'a', 'b', 'c'), { recursive: true });
    await writeFile(join(second, 'a', 'b', 'c', 'y.md'), 'y');
    await writeFile(join(first, 'a', '.DS_Store'), 'finder');
    await writeFile(join(first, 'a', 'b', 'c', '.DS_Store'), 'finder');
    await writeFile(join(first, 'a', 'b', 'user.md'), 'mine');

    expect((await uninstallAllGuidance(options)).removed).toEqual([first, second]);
    await expect(readdir(second)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readdir(join(first, 'a'))).sort()).toEqual(['.DS_Store', 'b']);
    expect(await readdir(join(first, 'a', 'b'))).toEqual(['user.md']);
    expect(warnings).toEqual([expect.stringContaining(`Removed Arch files from ${first}`)]);
  });

  it.skipIf(process.getuid?.() === 0)(
    'refuses an uninstall before removing anything when a folder is not writable',
    async () => {
      const root = await temporaryRoot();
      const options = {
        client: 'codex' as const,
        scope: 'user' as const,
        userRoot: root,
        skillsRoot,
      };
      const installed = await installAllGuidance({
        ...options,
        skills: ['arch-agent-guide', 'arch-topology'],
      });
      const readOnly = join(installed[1], 'references');
      await chmod(readOnly, 0o555);
      try {
        await expect(uninstallAllGuidance(options)).rejects.toThrow(/is not writable/);
      } finally {
        await chmod(readOnly, 0o755);
      }
      for (const destination of installed) {
        await expect(readFile(join(destination, 'SKILL.md'), 'utf8')).resolves.toMatch(/^---/);
      }
    },
  );

  it('names the skills already removed when a later removal fails, and finishes on re-run', async () => {
    const root = await temporaryRoot();
    const warnings: string[] = [];
    const installed = await installAllGuidance({
      client: 'claude',
      scope: 'user',
      userRoot: root,
      skillsRoot,
      skills: ['arch-agent-guide', 'arch-topology'],
    });
    await writeFile(join(installed[0], 'notes.md'), 'mine');
    const options = {
      client: 'claude' as const,
      scope: 'user' as const,
      userRoot: root,
      skillsRoot,
      onWarning: (message: string) => {
        warnings.push(message);
        writeFileSync(join(installed[1], 'SKILL.md'), 'edited after validation');
      },
    };

    await expect(uninstallAllGuidance(options)).rejects.toThrow(
      new RegExp(`Refusing modified guidance file .*Already uninstalled: ${installed[0]}`),
    );
    expect(warnings).toEqual([expect.stringContaining('contains files Arch did not install')]);
    expect(await readdir(installed[0])).toEqual(['notes.md']);
    expect(await readFile(join(installed[1], 'SKILL.md'), 'utf8')).toBe('edited after validation');
  });

  it('refuses a non-regular file where an owned file should be, instead of hanging', async () => {
    const root = await temporaryRoot();
    const options = { client: 'codex' as const, scope: 'user' as const, userRoot: root };
    const destination = await installGuidance({ ...options, skill: 'arch-release-check' });
    await rm(join(destination, 'agents', 'openai.yaml'));
    execFileSync('mkfifo', [join(destination, 'agents', 'openai.yaml')]);
    await expect(installGuidance({ ...options, skill: 'arch-release-check' })).rejects.toThrow(
      /not a regular file/,
    );
    await expect(uninstallGuidance({ ...options, skill: 'arch-release-check' })).rejects.toThrow(
      /not a regular file/,
    );
  });

  it('warns on a single-skill uninstall that leaves the folder for user files', async () => {
    const root = await temporaryRoot();
    const warnings: string[] = [];
    const options = {
      client: 'claude' as const,
      scope: 'project' as const,
      projectRoot: root,
      skill: 'arch-latency-cost',
      onWarning: (message: string) => warnings.push(message),
    };
    const destination = await installGuidance(options);
    await writeFile(join(destination, 'mine.md'), 'mine');
    expect(await uninstallGuidance(options)).toBe(destination);
    expect(warnings).toEqual([expect.stringContaining(`Removed Arch files from ${destination}`)]);
    expect(await readdir(destination)).toEqual(['mine.md']);
  });

  it.skipIf(process.getuid?.() === 0)(
    'checks every folder between the skill and a nested owned file before removing anything',
    async () => {
      const skills = await nestedSkills();
      const root = await temporaryRoot();
      const options = {
        client: 'claude' as const,
        scope: 'user' as const,
        userRoot: root,
        skillsRoot: skills,
      };
      const installed = await installAllGuidance(options);
      const middle = join(installed[1], 'a');
      await chmod(middle, 0o555);
      try {
        await expect(uninstallAllGuidance(options)).rejects.toThrow(
          new RegExp(`${middle} is not writable`),
        );
      } finally {
        await chmod(middle, 0o755);
      }
      for (const destination of installed) {
        expect(await readFile(join(destination, 'a', 'b', 'c', 'y.md'), 'utf8')).toBe('y');
      }
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'requires a writable skills folder only when a skill folder will be removed',
    async () => {
      const root = await temporaryRoot();
      const warnings: string[] = [];
      const options = {
        client: 'codex' as const,
        scope: 'user' as const,
        userRoot: root,
        skillsRoot,
        onWarning: (message: string) => warnings.push(message),
      };
      const installed = await installAllGuidance({
        ...options,
        skills: ['arch-agent-guide', 'arch-topology'],
      });
      const skillsFolder = join(root, 'skills');
      await chmod(skillsFolder, 0o555);
      try {
        await expect(uninstallAllGuidance(options)).rejects.toThrow(
          new RegExp(`${skillsFolder} is not writable`),
        );
        for (const destination of installed) {
          await expect(readFile(join(destination, 'SKILL.md'), 'utf8')).resolves.toMatch(/^---/);
        }

        await writeFile(join(installed[1], 'mine.md'), 'mine');
        const result = await uninstallAllGuidance({ ...options, skills: ['arch-topology'] });
        expect(result.removed).toEqual([installed[1]]);

        await writeFile(join(installed[0], 'agents', 'mine.md'), 'nested mine');
        const nested = await uninstallAllGuidance({ ...options, skills: ['arch-agent-guide'] });
        expect(nested.removed).toEqual([installed[0]]);
      } finally {
        await chmod(skillsFolder, 0o755);
      }
      expect(await readdir(installed[1])).toEqual(['mine.md']);
      expect(await readdir(installed[0])).toEqual(['agents']);
      expect(await readdir(join(installed[0], 'agents'))).toEqual(['mine.md']);
      expect(warnings).toEqual([
        expect.stringContaining(`Removed Arch files from ${installed[1]}`),
        expect.stringContaining(`Removed Arch files from ${installed[0]}`),
      ]);
    },
  );

  it('refuses a manifest that is not a regular file instead of hanging', async () => {
    const root = await temporaryRoot();
    const options = { client: 'codex' as const, scope: 'user' as const, userRoot: root };
    const destination = await installGuidance({ ...options, skill: 'arch-release-check' });
    await rm(join(destination, '.arch-mcp-guidance.json'));
    execFileSync('mkfifo', [join(destination, '.arch-mcp-guidance.json')]);
    await expect(uninstallGuidance({ ...options, skill: 'arch-release-check' })).rejects.toThrow(
      /Invalid Arch guidance ownership manifest/,
    );
    await expect(installGuidance({ ...options, skill: 'arch-release-check' })).rejects.toThrow(
      /Invalid Arch guidance ownership manifest/,
    );
  });

  it('treats user files named like object properties as user files', async () => {
    const olderSkills = await olderCopy();
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const root = await temporaryRoot();
      const options = { client: 'codex' as const, scope: 'user' as const, userRoot: root };
      const destination = await installGuidance({
        ...options,
        skill: 'arch-topology',
        sourceRoot: join(olderSkills, 'arch-topology'),
      });
      await writeFile(join(destination, name), 'user data');
      await expect(
        installAllGuidance({ ...options, skillsRoot, skills: ['arch-topology'] }),
      ).rejects.toThrow(new RegExp(`${name} was not installed by Arch`));
      expect(await readFile(join(destination, name), 'utf8')).toBe('user data');
      await uninstallGuidance({ ...options, skill: 'arch-topology' });
      expect(await readFile(join(destination, name), 'utf8')).toBe('user data');
    }
  });

  it('keeps the skip reasons when nothing requested could be uninstalled', async () => {
    const root = await temporaryRoot();
    await expect(
      uninstallAllGuidance({
        client: 'claude',
        scope: 'project',
        projectRoot: root,
        skillsRoot,
        skills: ['arch-topology'],
      }),
    ).rejects.toThrow(
      /No Arch guidance is installed for claude\/project \(skipped .*arch-topology: not installed\)/,
    );
  });

  it('keeps nested skill directories readable whatever the umask', async () => {
    const root = await temporaryRoot();
    const previous = process.umask(0o077);
    try {
      const [destination] = await installAllGuidance({
        client: 'codex',
        scope: 'user',
        userRoot: root,
        skillsRoot,
        skills: ['arch-explain-session'],
      });
      for (const directory of ['', 'agents', 'references']) {
        expect((await stat(join(destination, directory))).mode & 0o777).toBe(0o755);
      }
    } finally {
      process.umask(previous);
    }
  });

  it('restores every skill written or upgraded when a later write fails', async () => {
    const root = await temporaryRoot();
    const olderSkills = join(await temporaryRoot(), 'skills');
    await cp(skillsRoot, olderSkills, { recursive: true });
    await writeFile(join(olderSkills, 'arch-context-budget', 'SKILL.md'), '---\nname: x\n---\nold');
    const options = { client: 'claude' as const, scope: 'user' as const, userRoot: root };
    await installGuidance({
      ...options,
      skill: 'arch-context-budget',
      sourceRoot: join(olderSkills, 'arch-context-budget'),
    });
    const before = await snapshot(root);
    const attempted: string[] = [];

    await expect(
      installAllGuidance({
        ...options,
        skillsRoot,
        onBeforeWrite: (destination) => {
          attempted.push(destination);
          if (attempted.length === 4) throw new Error('disk full');
        },
      }),
    ).rejects.toThrow('disk full');
    expect(attempted.map((destination) => destination.split('/').at(-1))).toEqual([
      'arch-agent-guide',
      'arch-context-budget',
      'arch-eval-catalog',
      'arch-experience-contract',
    ]);
    expect(await snapshot(root)).toEqual(before);
  });

  it('finishes an interrupted uninstall and treats non-directories and bad manifests safely', async () => {
    const root = await temporaryRoot();
    const options = {
      client: 'claude' as const,
      scope: 'user' as const,
      userRoot: root,
      skillsRoot,
    };
    const installed = await installAllGuidance(options);
    await rm(join(installed[0], 'agents', 'openai.yaml'));
    await rm(join(installed[1], 'SKILL.md'));
    expect((await uninstallAllGuidance(options)).removed).toEqual(installed);
    expect(await readdir(join(root, 'skills'))).toEqual([]);

    await writeFile(join(root, 'skills', 'arch-topology'), 'a file, not a skill');
    await expect(uninstallAllGuidance(options)).rejects.toThrow(/No Arch guidance is installed/);
    await expect(installAllGuidance(options)).rejects.toThrow(/not owned by Arch/);
    await rm(join(root, 'skills', 'arch-topology'));

    const destination = await installGuidance({ ...options, skill: 'arch-release-check' });
    for (const raw of ['null', '{not json', '[]', '"text"']) {
      await writeFile(join(destination, '.arch-mcp-guidance.json'), raw);
      await expect(uninstallAllGuidance(options)).rejects.toThrow(
        /Invalid Arch guidance ownership manifest/,
      );
    }
  });

  it('never creates directories on a refused uninstall', async () => {
    const missing = join(await temporaryRoot(), 'not-created');
    await expect(
      uninstallAllGuidance({ client: 'codex', scope: 'user', userRoot: missing, skillsRoot }),
    ).rejects.toThrow(/No Arch guidance is installed for codex\/user/);
    await expect(
      uninstallGuidance({ client: 'codex', scope: 'user', userRoot: missing }),
    ).rejects.toThrow(/not owned by Arch/);
    await expect(readdir(missing)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('treats an empty CODEX_HOME as unset', async () => {
    const previousCodexHome = process.env.CODEX_HOME;
    const previousHome = process.env.HOME;
    const home = await temporaryRoot();
    process.env.CODEX_HOME = '';
    process.env.HOME = home;
    try {
      expect(await resolveDestination({ client: 'codex', scope: 'user' })).toBe(
        join(home, '.codex', 'skills', 'arch-platform'),
      );
    } finally {
      if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previousCodexHome;
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }
  });

  it('refuses the whole uninstall when any installed skill was modified, removing nothing', async () => {
    const root = await temporaryRoot();
    const options = {
      client: 'codex' as const,
      scope: 'project' as const,
      projectRoot: root,
      skillsRoot,
    };
    const installed = await installAllGuidance(options);
    const modified = join(root, '.codex', 'skills', 'arch-voice-design', 'references');
    await writeFile(join(modified, 'asr-test-set.md'), 'local edits');

    await expect(uninstallAllGuidance(options)).rejects.toThrow(/modified guidance file/);
    for (const destination of installed) {
      await expect(readFile(join(destination, 'SKILL.md'), 'utf8')).resolves.toMatch(/^---/);
    }

    await expect(uninstallAllGuidance({ ...options, client: 'claude' })).rejects.toThrow(
      /No Arch guidance is installed for claude\/project/,
    );
  });

  it('refuses ownership by another client or scope across the set', async () => {
    const root = await temporaryRoot();
    const options = { client: 'claude' as const, scope: 'user' as const, userRoot: root };
    const destination = await installGuidance({ ...options, skill: 'arch-eval-catalog' });
    const manifestPath = join(destination, '.arch-mcp-guidance.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    await writeFile(manifestPath, JSON.stringify({ ...manifest, scope: 'project' }));

    await expect(uninstallAllGuidance({ ...options, skillsRoot })).rejects.toThrow(
      /ownership does not match claude\/user/,
    );
    await expect(readFile(join(destination, 'SKILL.md'), 'utf8')).resolves.toMatch(/^---/);
  });

  it('refuses symlinked sources and symlinked skill destinations', async () => {
    const root = await temporaryRoot();
    const copiedSkills = join(await temporaryRoot(), 'skills');
    await cp(skillsRoot, copiedSkills, { recursive: true });
    const outside = await temporaryRoot();
    await writeFile(join(outside, 'secret.md'), 'not guidance');
    await symlink(join(outside, 'secret.md'), join(copiedSkills, 'arch-topology', 'linked.md'));
    const options = {
      client: 'codex' as const,
      scope: 'user' as const,
      userRoot: root,
      skillsRoot: copiedSkills,
    };
    await expect(installAllGuidance(options)).rejects.toThrow(/source symlink/);
    await expect(readdir(join(root, 'skills'))).rejects.toMatchObject({ code: 'ENOENT' });

    await mkdir(join(root, 'skills'), { recursive: true });
    await symlink(outside, join(root, 'skills', 'arch-agent-guide'));
    await expect(installAllGuidance({ ...options, skillsRoot })).rejects.toThrow(/symlink/);
    await expect(uninstallAllGuidance({ ...options, skillsRoot })).rejects.toThrow(/symlink/);
    expect(await readdir(outside)).toEqual(['secret.md']);
  });

  it('ignores non-skill entries and rejects sources without SKILL.md', async () => {
    const copiedSkills = join(await temporaryRoot(), 'skills');
    await mkdir(join(copiedSkills, 'a-skill', 'references'), { recursive: true });
    await writeFile(join(copiedSkills, 'a-skill', 'SKILL.md'), '---\nname: a-skill\n---\n');
    await writeFile(join(copiedSkills, 'a-skill', 'references', 'notes.md'), 'notes');
    await writeFile(join(copiedSkills, 'a-skill', '.arch-mcp-guidance.json'), '{}');
    await mkdir(join(copiedSkills, 'no-skill-file'));
    await mkdir(join(copiedSkills, 'Not_A_Skill'));
    await writeFile(join(copiedSkills, 'README.md'), 'not a skill');
    expect(await listBundledSkills(copiedSkills)).toEqual(['a-skill']);

    const root = await temporaryRoot();
    const [destination] = await installAllGuidance({
      client: 'claude',
      scope: 'user',
      userRoot: root,
      skillsRoot: copiedSkills,
    });
    const manifest = JSON.parse(
      await readFile(join(destination, '.arch-mcp-guidance.json'), 'utf8'),
    );
    expect(Object.keys(manifest.files)).toEqual(['SKILL.md', 'references/notes.md']);

    await writeFile(join(destination, 'references', 'mine.md'), 'keep me');
    await uninstallGuidance({ client: 'claude', scope: 'user', userRoot: root, skill: 'a-skill' });
    expect(await readFile(join(destination, 'references', 'mine.md'), 'utf8')).toBe('keep me');

    await expect(
      installGuidance({
        client: 'claude',
        scope: 'user',
        userRoot: await temporaryRoot(),
        skill: 'no-skill-file',
        sourceRoot: join(copiedSkills, 'no-skill-file'),
      }),
    ).rejects.toThrow(/has no SKILL.md/);
  });

  it('skips unmanaged look-alike directories on a default uninstall and reports them', async () => {
    const root = await temporaryRoot();
    const options = { client: 'claude' as const, scope: 'user' as const, userRoot: root };
    const platform = await installGuidance(options);
    const unmanaged = join(root, 'skills', 'arch-topology');
    await mkdir(unmanaged, { recursive: true });
    await writeFile(join(unmanaged, 'SKILL.md'), 'my own topology notes');

    await expect(uninstallAllGuidance({ ...options, skillsRoot })).resolves.toEqual({
      removed: [platform],
      skipped: [{ destination: unmanaged, reason: 'not owned by Arch' }],
    });
    expect(await readFile(join(unmanaged, 'SKILL.md'), 'utf8')).toBe('my own topology notes');

    await expect(
      uninstallAllGuidance({ ...options, skillsRoot, skills: ['arch-topology'] }),
    ).rejects.toThrow(/not owned by Arch/);
    expect(await readFile(join(unmanaged, 'SKILL.md'), 'utf8')).toBe('my own topology notes');
  });

  it('uninstalls skills from an earlier version that are no longer bundled', async () => {
    const root = await temporaryRoot();
    const olderSkills = join(await temporaryRoot(), 'skills');
    await cp(skillsRoot, olderSkills, { recursive: true });
    await mkdir(join(olderSkills, 'arch-retired'));
    await writeFile(
      join(olderSkills, 'arch-retired', 'SKILL.md'),
      '---\nname: arch-retired\n---\n',
    );
    const options = { client: 'codex' as const, scope: 'project' as const, projectRoot: root };
    await installAllGuidance({ ...options, skillsRoot: olderSkills });

    const retired = join(root, '.codex', 'skills', 'arch-retired');
    await expect(
      uninstallAllGuidance({ ...options, skillsRoot, skills: ['arch-retired', 'arch-missing'] }),
    ).resolves.toEqual({
      removed: [retired],
      skipped: [
        { destination: join(root, '.codex', 'skills', 'arch-missing'), reason: 'not installed' },
      ],
    });

    await installGuidance({
      ...options,
      skill: 'arch-retired',
      sourceRoot: join(olderSkills, 'arch-retired'),
    });
    const result = await uninstallAllGuidance({ ...options, skillsRoot });
    expect(result.removed).toContain(retired);
    expect(result.removed).toHaveLength(EXPECTED_SKILLS.length + 1);
    expect(result.skipped).toEqual([]);
    expect(await readdir(join(root, '.codex', 'skills'))).toEqual([]);
    expect((await readdir(join(root, '.codex'))).filter((name) => name.includes('tmp'))).toEqual(
      [],
    );
  });

  it('refuses source paths that could not be uninstalled later', async () => {
    const copiedSkills = join(await temporaryRoot(), 'skills');
    await cp(skillsRoot, copiedSkills, { recursive: true });
    await writeFile(join(copiedSkills, 'arch-topology', 'references', 'odd\\name.md'), 'x');
    const root = await temporaryRoot();
    await expect(
      installAllGuidance({
        client: 'claude',
        scope: 'user',
        userRoot: root,
        skillsRoot: copiedSkills,
      }),
    ).rejects.toThrow(/Unsupported guidance source path/);
    await expect(readdir(join(root, 'skills'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects manifests with unsafe or incomplete owned paths', async () => {
    const root = await temporaryRoot();
    const options = {
      client: 'codex' as const,
      scope: 'user' as const,
      userRoot: root,
      skill: 'arch-topology',
    };
    const destination = await installGuidance(options);
    const manifestPath = join(destination, '.arch-mcp-guidance.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const digest = manifest.files['SKILL.md'];
    for (const files of [
      { 'references/handoff-context.md': digest },
      { 'SKILL.md': digest, 'references//x.md': digest },
      { 'SKILL.md': digest, 'references\\x.md': digest },
      { 'SKILL.md': digest, './x.md': digest },
      { 'SKILL.md': digest, '/abs.md': digest },
      { 'SKILL.md': digest, '.arch-mcp-guidance.json': digest },
      { 'SKILL.md': digest, 'C:/outside.md': digest },
    ]) {
      await writeFile(manifestPath, JSON.stringify({ ...manifest, files }));
      await expect(uninstallGuidance(options)).rejects.toThrow(
        /Invalid Arch guidance ownership manifest/,
      );
    }
  });
});

// Customer and engagement identifiers that must never ship in the public package.
const CUSTOMER_IDENTIFIERS =
  /\b(boardwalk|continental|contitrade|verg[oö]lst|axis bank|charter|spectrum|dojtech|cigna|al-futtaim|mashreq|florida blue|best western|calgary|edmonton)\b/i;

async function listFiles(directory: string, prefix = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await listFiles(directory, path)));
    else files.push(path);
  }
  return files;
}

/** Every path under `root` with its file content, so a refusal can be shown to change nothing. */
async function snapshot(root: string, prefix = ''): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      result[`${path}/`] = 'directory';
      Object.assign(result, await snapshot(root, path));
    } else {
      result[path] = await readFile(join(root, path), 'utf8');
    }
  }
  return result;
}

/** Two skills whose owned files sit in nested folders: a/x.md and a/b/c/y.md. */
async function nestedSkills(): Promise<string> {
  const skills = join(await temporaryRoot(), 'skills');
  for (const skill of ['a-skill', 'b-skill']) {
    await mkdir(join(skills, skill, 'a', 'b', 'c'), { recursive: true });
    await writeFile(join(skills, skill, 'SKILL.md'), `---\nname: ${skill}\n---\n`);
    await writeFile(join(skills, skill, 'a', 'x.md'), 'x');
    await writeFile(join(skills, skill, 'a', 'b', 'c', 'y.md'), 'y');
  }
  return skills;
}

/** A copy of the bundled skills with two skills changed, standing in for an earlier release. */
async function olderCopy(): Promise<string> {
  const olderSkills = join(await temporaryRoot(), 'skills');
  await cp(skillsRoot, olderSkills, { recursive: true });
  for (const skill of ['arch-agent-guide', 'arch-topology']) {
    await writeFile(join(olderSkills, skill, 'SKILL.md'), `---\nname: ${skill}\n---\nold`);
  }
  return olderSkills;
}

async function temporaryRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'arch-skill-set-')));
  roots.push(root);
  return root;
}
