import { createHash } from 'node:crypto';
import { constants as fsConstants, existsSync } from 'node:fs';
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARCH_MCP_SERVER_VERSION } from './tools/persona.js';

const MANIFEST_NAME = '.arch-mcp-guidance.json';
const MANIFEST_SCHEMA_VERSION = 1;
const FILE_MODE = 0o644;
const DIRECTORY_MODE = 0o755;
const SKILL_FILE = 'SKILL.md';
const SHA256 = /^[a-f0-9]{64}$/;
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Files an operating system drops into folders a user browses; never treated as user content. */
const OS_METADATA_FILES = ['.DS_Store', 'Thumbs.db', 'desktop.ini'];

export const DEFAULT_GUIDANCE_SKILL = 'arch-platform';

export type GuidanceClient = 'codex' | 'claude';
export type GuidanceScope = 'user' | 'project';

interface GuidanceManifest {
  readonly schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
  readonly packageVersion: string;
  readonly knowledgeSchemaVersion: '1';
  readonly client: GuidanceClient;
  readonly scope: GuidanceScope;
  readonly files: Readonly<Record<string, string>>;
}

interface GuidanceTargetOptions {
  readonly client: GuidanceClient;
  readonly scope: GuidanceScope;
  readonly userRoot?: string;
  readonly projectRoot?: string;
}

export interface GuidanceInstallOptions extends GuidanceTargetOptions {
  /** Receives non-fatal problems after a successful install; without it they are thrown. */
  readonly onWarning?: (message: string) => void;
  /** Source directory of the single skill to install. Defaults to the bundled skill directory. */
  readonly sourceRoot?: string;
  /** Skill to install or uninstall. Defaults to `arch-platform`. */
  readonly skill?: string;
}

export interface GuidanceSetOptions extends GuidanceTargetOptions {
  /** Directory holding one sub-directory per skill. Defaults to the package's `skills/`. */
  readonly skillsRoot?: string;
  /** Subset of bundled skills. Defaults to every bundled skill. */
  readonly skills?: readonly string[];
  /**
   * Called before each skill is written, for progress reporting. Throwing aborts the install;
   * every skill written or upgraded by the call is then restored to its previous state.
   */
  readonly onBeforeWrite?: (destination: string) => void | Promise<void>;
  /**
   * Receives non-fatal problems: a previous version's backup that could not be removed after a
   * successful install (thrown when no handler is given), or a skill folder left in place on
   * uninstall because it holds files the user added.
   */
  readonly onWarning?: (message: string) => void;
}

export interface GuidanceUninstallResult {
  readonly removed: string[];
  /** Directories left in place, with the reason: not installed, or not owned by Arch. */
  readonly skipped: Array<{ readonly destination: string; readonly reason: string }>;
}

interface PlannedSkill {
  readonly destination: string;
  readonly files: Readonly<Record<string, string>>;
  readonly manifest: GuidanceManifest;
  /** `none`: already current. `create`: new. `replace`: upgrade an unmodified Arch-owned install. */
  readonly action: 'none' | 'create' | 'replace';
  /** The installed manifest a `replace` was validated against, re-checked just before writing. */
  readonly previous?: GuidanceManifest;
}

interface PlannedRemoval {
  readonly manifest: GuidanceManifest;
  /** OS metadata files in Arch-owned directories that hold nothing else, found during validation. */
  readonly metadata: readonly string[];
  /** True when the skill folder holds only Arch content, so the folder itself will be removed. */
  readonly emptiesRoot: boolean;
}

interface CommittedSkill {
  readonly target: string;
  readonly backupRoot?: string;
}

export async function installGuidance(options: GuidanceInstallOptions): Promise<string> {
  const skill = skillName(options.skill);
  const sourceRoot = options.sourceRoot ?? join(defaultSkillsRoot(), skill);
  const plan = await planSkillInstall(options, skill, sourceRoot);
  await commitPlans([plan], undefined, options.onWarning);
  return plan.destination;
}

export async function uninstallGuidance(options: GuidanceInstallOptions): Promise<string> {
  const destination = await destinationFor(options, false);
  const removal = await assertRemovable(destination, options);
  await removeSkill(destination, removal);
  await warnIfLeftInPlace(destination, options.onWarning);
  return destination;
}

/**
 * Install or upgrade every requested bundled skill, or none. Every destination is checked before
 * the first write. If a later write fails, skills written by this call are removed and skills it
 * upgraded are restored.
 */
export async function installAllGuidance(options: GuidanceSetOptions): Promise<string[]> {
  const skillsRoot = options.skillsRoot ?? defaultSkillsRoot();
  const skills = await selectSkills(skillsRoot, options.skills);
  const plans: PlannedSkill[] = [];
  for (const skill of skills) {
    plans.push(await planSkillInstall({ ...options, skill }, skill, join(skillsRoot, skill)));
  }
  await commitPlans(plans, options.onBeforeWrite, options.onWarning);
  return plans.map(({ destination }) => destination);
}

/**
 * Uninstall Arch-owned skills, or none. Without `skills`, this covers every bundled skill plus any
 * Arch-owned skill left by an earlier package version; directories without an Arch manifest are
 * skipped and reported. Named `skills` must be Arch-owned when present. Any Arch-owned skill that
 * is modified, symlinked, not writable or owned by another client/scope stops the call before
 * anything is removed. If a deletion still fails partway, the error names the skills already
 * removed; owned files that are already missing are tolerated, so re-running finishes the job.
 */
export async function uninstallAllGuidance(
  options: GuidanceSetOptions,
): Promise<GuidanceUninstallResult> {
  const explicit = options.skills !== undefined && options.skills.length > 0;
  const skills = explicit
    ? uniqueSorted((options.skills ?? []).map(skillName))
    : await installedOrBundledSkills(options);
  const removable: Array<{ destination: string; removal: PlannedRemoval }> = [];
  const skipped: Array<{ destination: string; reason: string }> = [];
  for (const skill of skills) {
    const destination = await destinationFor({ ...options, skill }, false);
    await assertNoSymlink(destination);
    if (!(await pathExists(destination))) {
      if (explicit) skipped.push({ destination, reason: 'not installed' });
      continue;
    }
    if (!explicit && !(await pathExists(join(destination, MANIFEST_NAME)))) {
      skipped.push({ destination, reason: 'not owned by Arch' });
      continue;
    }
    removable.push({ destination, removal: await assertRemovable(destination, options) });
  }
  if (removable.length === 0) {
    const details = skipped.map(({ destination, reason }) => `${destination}: ${reason}`);
    throw new Error(
      `No Arch guidance is installed for ${options.client}/${options.scope}` +
        (details.length > 0 ? ` (skipped ${details.join('; ')})` : ''),
    );
  }
  const done: string[] = [];
  for (const { destination, removal } of removable) {
    try {
      await removeSkill(destination, removal);
    } catch (error) {
      if (done.length === 0) throw error;
      throw new AggregateError(
        [error],
        `${describe(error)}. Already uninstalled: ${done.join(', ')}. ` +
          'Fix the cause and run uninstall again to finish.',
      );
    }
    done.push(destination);
    await warnIfLeftInPlace(destination, options.onWarning);
  }
  return { removed: removable.map(({ destination }) => destination), skipped };
}

/** Names of the skills bundled under `skillsRoot`, sorted, each with a `SKILL.md`. */
export async function listBundledSkills(skillsRoot = defaultSkillsRoot()): Promise<string[]> {
  const entries = await readdir(skillsRoot, { withFileTypes: true });
  const skills: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !SKILL_NAME.test(entry.name)) continue;
    if (await pathExists(join(skillsRoot, entry.name, SKILL_FILE))) skills.push(entry.name);
  }
  return skills.sort();
}

export async function resolveDestination(options: GuidanceInstallOptions): Promise<string> {
  return destinationFor(options, true);
}

async function destinationFor(options: GuidanceInstallOptions, create: boolean): Promise<string> {
  const skill = skillName(options.skill);
  const base =
    options.scope === 'project'
      ? resolve(options.projectRoot ?? process.cwd())
      : resolve(options.userRoot ?? defaultUserRoot(options.client));
  const root = await realpath(base).catch(async (error: unknown) => {
    if (!isMissing(error)) throw error;
    if (!create) return base;
    await mkdir(base, { recursive: true });
    return realpath(base);
  });
  const clientDirectory = options.client === 'codex' ? '.codex' : '.claude';
  return options.scope === 'project'
    ? join(root, clientDirectory, 'skills', skill)
    : join(root, 'skills', skill);
}

async function installedOrBundledSkills(options: GuidanceSetOptions): Promise<string[]> {
  const bundled = await listBundledSkills(options.skillsRoot ?? defaultSkillsRoot());
  const skillsDirectory = dirname(await destinationFor(options, false));
  await assertNoSymlink(skillsDirectory);
  const installed: string[] = [];
  const entries = await readdir(skillsDirectory, { withFileTypes: true }).catch(
    (error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    },
  );
  for (const entry of entries) {
    if (!entry.isDirectory() || !SKILL_NAME.test(entry.name)) continue;
    if (await pathExists(join(skillsDirectory, entry.name, MANIFEST_NAME))) {
      installed.push(entry.name);
    }
  }
  return uniqueSorted([...bundled, ...installed]);
}

function uniqueSorted(names: readonly string[]): string[] {
  return [...names]
    .sort()
    .filter((name, index, sorted) => index === 0 || sorted[index - 1] !== name);
}

function skillName(skill: string | undefined): string {
  const name = skill ?? DEFAULT_GUIDANCE_SKILL;
  if (!SKILL_NAME.test(name)) throw new Error(`Invalid Arch guidance skill name: ${name}`);
  return name;
}

async function selectSkills(
  skillsRoot: string,
  requested: readonly string[] | undefined,
): Promise<string[]> {
  const bundled = await listBundledSkills(skillsRoot);
  if (requested === undefined || requested.length === 0) return bundled;
  const unknown = requested.filter((skill) => !bundled.includes(skill));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown Arch guidance skill: ${unknown.join(', ')}. Bundled skills: ${bundled.join(', ')}`,
    );
  }
  return bundled.filter((skill) => requested.includes(skill));
}

async function planSkillInstall(
  options: GuidanceInstallOptions,
  skill: string,
  sourceRoot: string,
): Promise<PlannedSkill> {
  const destination = await resolveDestination({ ...options, skill });
  await assertNoSymlink(destination);
  const files = await loadSourceFiles(sourceRoot);
  const desired = manifest(options, files);
  if (!(await pathExists(destination))) {
    return { destination, files, manifest: desired, action: 'create' };
  }
  const current = await readOwnedManifest(destination);
  if (JSON.stringify(current) === JSON.stringify(desired)) {
    await assertOwnedFilesMatch(destination, current, false);
    return { destination, files, manifest: desired, action: 'none' };
  }
  if (current.client !== options.client || current.scope !== options.scope) {
    throw new Error(`Guidance ownership does not match ${options.client}/${options.scope}`);
  }
  await assertOwnedFilesMatch(destination, current, false);
  await assertOnlyOwnedFiles(destination, current);
  return { destination, files, manifest: desired, action: 'replace', previous: current };
}

async function commitPlans(
  plans: readonly PlannedSkill[],
  onBeforeWrite?: (destination: string) => void | Promise<void>,
  onWarning?: (message: string) => void,
): Promise<void> {
  const committed: CommittedSkill[] = [];
  try {
    for (const plan of plans) {
      if (plan.action === 'none') continue;
      await onBeforeWrite?.(plan.destination);
      committed.push(await writeSkill(plan));
    }
  } catch (error) {
    const cleanup = new CleanupErrors();
    for (const { target, backupRoot } of committed.reverse()) {
      await cleanup.attempt(() => rm(target, { recursive: true, force: true }));
      if (backupRoot) await cleanup.attempt(() => restoreBackup(backupRoot, target));
    }
    cleanup.rethrow(error);
  }
  const leftovers: string[] = [];
  for (const { backupRoot } of committed) {
    if (!backupRoot) continue;
    await rm(backupRoot, { recursive: true, force: true }).catch((error: unknown) => {
      leftovers.push(`${backupRoot} (${describe(error)})`);
    });
  }
  if (leftovers.length === 0) return;
  const message =
    'Installed guidance, but could not remove the previous version kept at: ' +
    `${leftovers.join('; ')}. Delete it manually.`;
  if (!onWarning) throw new Error(message);
  onWarning(message);
}

async function writeSkill(plan: PlannedSkill): Promise<CommittedSkill> {
  await assertNoSymlink(plan.destination);
  const parent = dirname(plan.destination);
  await mkdir(parent, { recursive: true });
  const safeParent = await realpath(parent);
  const target = join(safeParent, basename(plan.destination));
  // Stage outside the skills directory so an interrupted install is never discovered as a skill.
  const staging = dirname(safeParent);
  const temporary = await mkdtemp(join(staging, '.arch-guidance.tmp-'));
  let backupRoot: string | undefined;
  let backedUp = false;
  try {
    for (const [relativePath, content] of Object.entries(plan.files)) {
      const file = join(temporary, relativePath);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content, { encoding: 'utf8', mode: FILE_MODE, flag: 'wx' });
    }
    await writeFile(join(temporary, MANIFEST_NAME), `${JSON.stringify(plan.manifest, null, 2)}\n`, {
      encoding: 'utf8',
      mode: FILE_MODE,
      flag: 'wx',
    });
    await chmodDirectories(temporary);
    if (plan.action === 'replace' && plan.previous) {
      // Re-check right before replacing, in case the user changed the skill since planning.
      await assertOwnedFilesMatch(target, plan.previous, false);
      await assertOnlyOwnedFiles(target, plan.previous);
      backupRoot = await mkdtemp(join(staging, '.arch-guidance.old-'));
      await rename(target, join(backupRoot, 'skill'));
      backedUp = true;
    }
    await rename(temporary, target);
    return { target, backupRoot };
  } catch (error) {
    const cleanup = new CleanupErrors();
    await cleanup.attempt(() => rm(temporary, { recursive: true, force: true }));
    const backup = backupRoot;
    if (backup && backedUp) await cleanup.attempt(() => restoreBackup(backup, target));
    else if (backup) await cleanup.attempt(() => rm(backup, { recursive: true, force: true }));
    if ((error as { code?: string }).code === 'EXDEV') {
      return cleanup.rethrow(
        new Error(
          `Cannot install guidance at ${target}: ${staging} and ${safeParent} are on different ` +
            'file systems',
        ),
      );
    }
    return cleanup.rethrow(error);
  }
}

async function chmodDirectories(directory: string): Promise<void> {
  await chmod(directory, DIRECTORY_MODE);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) await chmodDirectories(join(directory, entry.name));
  }
}

async function restoreBackup(backupRoot: string, target: string): Promise<void> {
  await rename(join(backupRoot, 'skill'), target);
  await rm(backupRoot, { recursive: true, force: true });
}

/** Collects rollback failures so they are reported with the error that caused the rollback. */
class CleanupErrors {
  private readonly failures: unknown[] = [];

  async attempt(task: () => Promise<unknown>): Promise<void> {
    try {
      await task();
    } catch (failure) {
      this.failures.push(failure);
    }
  }

  rethrow(error: unknown): never {
    if (this.failures.length === 0) throw error;
    throw new AggregateError(
      [error, ...this.failures],
      `${describe(error)}; rollback incomplete: ${this.failures.map(describe).join('; ')}`,
    );
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function warnIfLeftInPlace(
  destination: string,
  onWarning: ((message: string) => void) | undefined,
): Promise<void> {
  if (!(await pathExists(destination))) return;
  onWarning?.(
    `Removed Arch files from ${destination}; the folder was left in place because it still ` +
      'contains files Arch did not install',
  );
}

async function assertRemovable(
  destination: string,
  options: GuidanceTargetOptions,
): Promise<PlannedRemoval> {
  await assertNoSymlink(destination);
  const current = await readOwnedManifest(destination);
  if (current.client !== options.client || current.scope !== options.scope) {
    throw new Error(`Guidance ownership does not match ${options.client}/${options.scope}`);
  }
  await assertOwnedFilesMatch(destination, current, true);
  const { metadata, emptiesRoot } = await removableMetadata(destination, current);
  await assertWritable(destination, current, emptiesRoot);
  return { manifest: current, metadata, emptiesRoot };
}

/**
 * OS metadata files that would otherwise keep an Arch-owned directory from being removed. Only
 * directories that hold owned paths are read, and only when they hold nothing the user added, so
 * uninstall never reads or changes a user's own folders.
 */
async function removableMetadata(
  destination: string,
  manifest: GuidanceManifest,
): Promise<{ metadata: string[]; emptiesRoot: boolean }> {
  const owned = Object.keys(manifest.files);
  const ownedDirectories = uniqueSorted([
    '',
    ...owned.flatMap((path) =>
      path
        .split('/')
        .slice(0, -1)
        .map((_, index, segments) => segments.slice(0, index + 1).join('/')),
    ),
  ]);
  const metadata: string[] = [];
  const archOnly: string[] = [];
  // Deepest first, so a folder counts as Arch-only only if its owned subfolders are too.
  const deepestFirst = [...ownedDirectories].sort(
    (left, right) => (right ? depth(right) : 0) - (left ? depth(left) : 0),
  );
  for (const directory of deepestFirst) {
    const entries = await readdir(join(destination, directory), { withFileTypes: true }).catch(
      (error: unknown) => {
        if (isMissing(error)) return [];
        throw error;
      },
    );
    const found: string[] = [];
    let onlyArchContent = true;
    for (const entry of entries) {
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isFile() && OS_METADATA_FILES.includes(entry.name)) found.push(path);
      else if (entry.isDirectory() && archOnly.includes(path)) continue;
      else if (entry.isFile() && (path === MANIFEST_NAME || Object.hasOwn(manifest.files, path))) {
        continue;
      } else onlyArchContent = false;
    }
    if (onlyArchContent) {
      archOnly.push(directory);
      metadata.push(...found);
    }
  }
  return { metadata, emptiesRoot: archOnly.includes('') };
}

/**
 * Every folder an uninstall deletes from must be writable, checked before anything is removed:
 * the skill folder, every folder between it and an owned file, and the skills folder when the
 * skill folder itself will be removed.
 */
async function assertWritable(
  destination: string,
  manifest: GuidanceManifest,
  emptiesRoot: boolean,
): Promise<void> {
  const folders = uniqueSorted([
    destination,
    ...(emptiesRoot ? [dirname(destination)] : []),
    ...Object.keys(manifest.files).flatMap((path) => {
      const ancestors: string[] = [];
      let folder = dirname(ownedTarget(destination, path));
      while (folder !== destination && folder.startsWith(destination)) {
        ancestors.push(folder);
        folder = dirname(folder);
      }
      return ancestors;
    }),
  ]);
  for (const folder of folders) {
    await access(folder, fsConstants.W_OK | fsConstants.X_OK).catch((error: unknown) => {
      if (isMissing(error)) return;
      throw new Error(`Cannot uninstall guidance at ${destination}: ${folder} is not writable`);
    });
  }
}

async function removeSkill(destination: string, removal: PlannedRemoval): Promise<void> {
  const { manifest: current, metadata, emptiesRoot } = removal;
  // Re-check just before deleting, in case the user edited a file since validation.
  await assertOwnedFilesMatch(destination, current, true);
  let removedAny = false;
  try {
    for (const path of metadata) {
      await rm(ownedTarget(destination, path), { force: true });
      removedAny = true;
    }
    const ordered = Object.keys(current.files).sort((left, right) => depth(right) - depth(left));
    for (const relativePath of ordered) {
      const target = ownedTarget(destination, relativePath);
      await assertNoOwnedPathSymlink(destination, relativePath);
      await rm(target, { force: true });
      removedAny = true;
      for (let parent = dirname(target); parent !== destination; parent = dirname(parent)) {
        const removed = await rmdir(parent).then(
          () => true,
          (error: unknown) => {
            handleNonEmptyDirectory(error);
            return false;
          },
        );
        if (!removed) break;
      }
    }
    await rm(join(destination, MANIFEST_NAME));
    // A folder that keeps user files is left alone; trying to remove it fails in a read-only parent.
    if (emptiesRoot) await rmdir(destination).catch(handleNonEmptyDirectory);
  } catch (error) {
    if (!removedAny) throw error;
    throw new AggregateError([error], `${describe(error)}. Partly removed: ${destination}`);
  }
}

function defaultUserRoot(client: GuidanceClient): string {
  if (client === 'codex') return process.env.CODEX_HOME || join(homedir(), '.codex');
  return join(homedir(), '.claude');
}

function defaultSkillsRoot(): string {
  // `src/` in a source checkout, `dist/src/` in the published package.
  const candidates = ['../skills/', '../../skills/'].map((path) =>
    fileURLToPath(new URL(path, import.meta.url)),
  );
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

async function loadSourceFiles(sourceRoot: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  await collectSourceFiles(resolve(sourceRoot), '', files);
  if (files[SKILL_FILE] === undefined) {
    throw new Error(`Arch guidance source has no ${SKILL_FILE}: ${sourceRoot}`);
  }
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

async function collectSourceFiles(
  root: string,
  prefix: string,
  files: Record<string, string>,
): Promise<void> {
  const directory = prefix ? join(root, prefix) : root;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isFile() && entry.name === MANIFEST_NAME) continue;
    if (!isOwnedPath(relativePath)) {
      throw new Error(`Unsupported guidance source path: ${join(root, relativePath)}`);
    }
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing guidance source symlink: ${join(root, relativePath)}`);
    }
    if (entry.isDirectory()) await collectSourceFiles(root, relativePath, files);
    else if (entry.isFile()) {
      files[relativePath] = await readFile(join(root, relativePath), 'utf8');
    }
  }
}

function manifest(
  options: GuidanceTargetOptions,
  files: Readonly<Record<string, string>>,
): GuidanceManifest {
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    packageVersion: ARCH_MCP_SERVER_VERSION,
    knowledgeSchemaVersion: '1',
    client: options.client,
    scope: options.scope,
    files: Object.fromEntries(
      Object.entries(files).map(([path, content]) => [path, hash(content)]),
    ),
  };
}

async function readOwnedManifest(destination: string): Promise<GuidanceManifest> {
  await assertNoOwnedPathSymlink(destination, MANIFEST_NAME);
  const manifestKind = await lstat(join(destination, MANIFEST_NAME)).catch((error: unknown) => {
    if (isMissing(error)) return undefined;
    throw error;
  });
  if (manifestKind && !manifestKind.isFile()) {
    throw new Error(`Invalid Arch guidance ownership manifest at ${destination}`);
  }
  const raw = await readFile(join(destination, MANIFEST_NAME), 'utf8').catch((error: unknown) => {
    if (isMissing(error)) throw new Error(`Existing guidance is not owned by Arch: ${destination}`);
    throw error;
  });
  const invalid = new Error(`Invalid Arch guidance ownership manifest at ${destination}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw invalid;
  }
  if (typeof parsed !== 'object' || parsed === null) throw invalid;
  const candidate = parsed as Partial<GuidanceManifest>;
  const fileEntries =
    candidate.files && typeof candidate.files === 'object' ? Object.entries(candidate.files) : [];
  if (
    candidate.schemaVersion !== MANIFEST_SCHEMA_VERSION ||
    typeof candidate.packageVersion !== 'string' ||
    candidate.knowledgeSchemaVersion !== '1' ||
    (candidate.client !== 'codex' && candidate.client !== 'claude') ||
    (candidate.scope !== 'user' && candidate.scope !== 'project') ||
    !fileEntries.some(([path]) => path === SKILL_FILE) ||
    !fileEntries.every(([path, digest]) => isOwnedPath(path) && SHA256.test(String(digest)))
  )
    throw invalid;
  return candidate as GuidanceManifest;
}

function isOwnedPath(path: string): boolean {
  if (path === MANIFEST_NAME || /[\\:]/.test(path) || path.startsWith('/')) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

async function assertOwnedFilesMatch(
  destination: string,
  manifest: GuidanceManifest,
  allowMissing: boolean,
): Promise<void> {
  for (const [relativePath, expectedHash] of Object.entries(manifest.files)) {
    const target = ownedTarget(destination, relativePath);
    await assertNoOwnedPathSymlink(destination, relativePath);
    const kind = await lstat(target).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (kind && !kind.isFile() && !kind.isDirectory()) {
      throw new Error(`Refusing modified guidance file ${target} (not a regular file)`);
    }
    const content = await readFile(target).catch((error: unknown) => {
      const code = (error as { code?: string }).code;
      if (code === 'EISDIR') {
        throw new Error(`Refusing modified guidance file ${target} (now a directory)`);
      }
      if (code === 'ENOTDIR') {
        throw new Error(
          `Refusing modified guidance file ${target} (a parent folder is now a file)`,
        );
      }
      if (code !== 'ENOENT') throw error;
      if (allowMissing) return null;
      throw new Error(
        `Refusing modified guidance file ${target} (missing); ` +
          'run arch-mcp-guidance uninstall with the same --client and --scope, then install again',
      );
    });
    if (content !== null && hash(content) !== expectedHash) {
      throw new Error(`Refusing modified guidance file ${target}`);
    }
  }
}

async function assertOnlyOwnedFiles(
  destination: string,
  manifest: GuidanceManifest,
  prefix = '',
): Promise<void> {
  const directory = prefix ? join(destination, prefix) : destination;
  const owned = Object.keys(manifest.files);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing guidance path through symlink: ${join(directory, entry.name)}`);
    }
    const isOwned = entry.isDirectory()
      ? owned.some((path) => path.startsWith(`${relativePath}/`))
      : relativePath === MANIFEST_NAME ||
        Object.hasOwn(manifest.files, relativePath) ||
        OS_METADATA_FILES.includes(entry.name);
    if (!isOwned) {
      throw new Error(
        `Refusing to upgrade guidance at ${destination}: ${relativePath} was not installed by ` +
          'Arch. Move it, or run arch-mcp-guidance uninstall first.',
      );
    }
    if (entry.isDirectory()) await assertOnlyOwnedFiles(destination, manifest, relativePath);
  }
}

function ownedTarget(destination: string, relativePath: string): string {
  const root = resolve(destination);
  const target = resolve(root, relativePath);
  const child = relative(root, target);
  if (!child || isAbsolute(child) || child.startsWith(`..${sep}`) || child === '..') {
    throw new Error(`Invalid Arch guidance ownership path: ${relativePath}`);
  }
  return target;
}

async function assertNoSymlink(destination: string): Promise<void> {
  let current = destination;
  while (current !== dirname(current)) {
    const stat = await lstat(current).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (stat?.isSymbolicLink())
      throw new Error(`Refusing guidance path through symlink: ${current}`);
    current = dirname(current);
  }
}

async function assertNoOwnedPathSymlink(destination: string, relativePath: string): Promise<void> {
  ownedTarget(destination, relativePath);
  let current = resolve(destination);
  for (const segment of relativePath.split('/')) {
    current = join(current, segment);
    const stat = await lstat(current).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (stat?.isSymbolicLink()) {
      throw new Error(`Refusing guidance path through symlink: ${current}`);
    }
  }
}

async function pathExists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (error: unknown) => {
      if (isMissing(error)) return false;
      throw error;
    },
  );
}

function depth(path: string): number {
  return path.split('/').length;
}

function hash(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function handleNonEmptyDirectory(error: unknown): void {
  const code = (error as { code?: string }).code;
  if (code !== 'ENOTEMPTY' && code !== 'ENOENT') throw error;
}
