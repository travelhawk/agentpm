import path from 'node:path';

import { readTextFile } from '@agentpm/fs';
import type { AdapterId, RemotePluginReference } from '@agentpm/shared';

// Marketplace manifests can list plugins that live in another git repository.
// Claude Code knows these object sources:
//   { "source": "github", "repo": "owner/repo", "ref"?: "main" }
//   { "source": "url", "url": "https://host/owner/repo.git", "ref"?: "main" }
//   { "source": "git-subdir", "url": "...", "path": "plugins/foo", "ref"?: "main" }
// AgentPM turns each into a git locator plus a folder inside that repository.
// Other source types (for example `npm`) are reported, not installed.

export interface ParsedRemoteSource {
  locator: string;
  ref: string | null;
  path: string;
  sourceType: string;
}

const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/;
const SCP_URL = /^git@([A-Za-z0-9][A-Za-z0-9.-]*):(\S+)$/;
const SAFE_PLUGIN_NAME = /^[a-z0-9][a-z0-9._-]*$/i;
const SUPPORTED_TYPES = new Set(['github', 'url', 'git', 'git-subdir']);

export interface RemoteSourceOptions {
  /**
   * Accept `file://` URLs. Off by default: a marketplace in an untrusted
   * repository must not point AgentPM at a repository on this machine.
   * Set `AGENTPM_ALLOW_FILE_PLUGIN_SOURCES=1` for local mirrors and tests.
   */
  allowFileUrls?: boolean | undefined;
}

export function remoteSourceOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): RemoteSourceOptions {
  return { allowFileUrls: env.AGENTPM_ALLOW_FILE_PLUGIN_SOURCES === '1' };
}

function asText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : null;
}

// A `.` or `..` segment anywhere in the repository address. AgentPM's git
// layer resolves some addresses as local paths when they exist, so a segment
// like `https://x/../../repo` could reach a folder on this machine.
function hasDotSegment(repoPath: string): boolean {
  let decoded = repoPath;
  try {
    decoded = decodeURIComponent(repoPath);
  } catch {
    return true;
  }
  return decoded
    .split(/[\\/]/)
    .some((segment) => segment === '.' || segment === '..');
}

function toGitLocator(
  value: string | null,
  options: RemoteSourceOptions,
): string | null {
  if (!value || /\s/.test(value)) {
    return null;
  }
  const repo = value.replace(/\.git$/i, '');
  if (GITHUB_REPO.test(repo) && !value.includes(':')) {
    return hasDotSegment(repo) ? null : `github:${repo}`;
  }
  const scp = SCP_URL.exec(value);
  if (scp) {
    return hasDotSegment(scp[2]!) ? null : value;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  // `new URL` already folds `..` away, so check the text as written too.
  const written = value.slice(value.indexOf('//') + 2);
  if (hasDotSegment(written)) {
    return null;
  }
  if (url.protocol === 'https:' || url.protocol === 'ssh:') {
    return url.hostname ? value : null;
  }
  if (url.protocol === 'file:' && options.allowFileUrls) {
    return value;
  }
  return null;
}

// A folder inside the plugin repository. It must stay inside that repository:
// no absolute path and no `..` segment.
export function normalizeRemotePluginPath(value: unknown): string | null {
  if (value === undefined || value === null || value === '') {
    return '.';
  }
  if (typeof value !== 'string') {
    return null;
  }
  const slashed = value.trim().replace(/\\/g, '/');
  if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) {
    return null;
  }
  const segments = slashed
    .split('/')
    .filter((segment) => segment && segment !== '.');
  if (segments.some((segment) => segment === '..')) {
    return null;
  }
  return segments.length === 0 ? '.' : segments.join('/');
}

export function parseMarketplaceRemoteSource(
  source: unknown,
  options: RemoteSourceOptions = {},
): ParsedRemoteSource | null {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return null;
  }
  const record = source as Record<string, unknown>;
  const sourceType = asText(record.source);
  const ref = asText(record.ref);

  let locator: string | null = null;
  let pluginPath: string | null = '.';
  switch (sourceType) {
    case 'github':
      locator = toGitLocator(asText(record.repo), options);
      if (locator && !locator.startsWith('github:')) {
        locator = null;
      }
      pluginPath = normalizeRemotePluginPath(record.path);
      break;
    case 'url':
    case 'git':
    case 'git-subdir':
      locator = toGitLocator(
        asText(record.url) ?? asText(record.repo),
        options,
      );
      pluginPath = normalizeRemotePluginPath(record.path);
      break;
    default:
      return null;
  }

  if (!locator || !pluginPath) {
    return null;
  }
  return { locator, ref, path: pluginPath, sourceType };
}

async function readJson(
  filePath: string,
): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await readTextFile(filePath));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export interface RemotePluginScan {
  plugins: RemotePluginReference[];
  warnings: string[];
}

// Reads the root marketplace manifests of a repository and returns the plugins
// they list from other git repositories. `localNames` holds `<adapter>:<name>`
// keys of plugins already found in this checkout; those win over a remote
// entry with the same name.
export async function detectRemoteMarketplacePlugins(
  rootPath: string,
  marketplaces: Array<{ adapter: AdapterId; files: string[] }>,
  localNames: Set<string>,
  options: RemoteSourceOptions = {},
): Promise<RemotePluginScan> {
  const plugins: RemotePluginReference[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();

  for (const marketplace of marketplaces) {
    for (const relativeFile of marketplace.files) {
      const manifest = await readJson(path.join(rootPath, relativeFile));
      const entries = Array.isArray(manifest?.plugins) ? manifest.plugins : [];
      for (const rawEntry of entries) {
        if (!rawEntry || typeof rawEntry !== 'object') {
          continue;
        }
        const record = rawEntry as Record<string, unknown>;
        // Local string/`local` sources are handled by plugin detection.
        if (typeof record.source === 'string') {
          continue;
        }
        const sourceRecord =
          record.source && typeof record.source === 'object'
            ? (record.source as Record<string, unknown>)
            : null;
        if (!sourceRecord || sourceRecord.source === 'local') {
          continue;
        }
        const name = asText(record.name);
        if (!name || !SAFE_PLUGIN_NAME.test(name)) {
          warnings.push(
            `Skipped a marketplace plugin in ${relativeFile} with an unsafe or missing name.`,
          );
          continue;
        }
        const key = `${marketplace.adapter}:${name}`;
        if (localNames.has(key) || seen.has(key)) {
          continue;
        }
        const parsed = parseMarketplaceRemoteSource(sourceRecord, options);
        if (!parsed) {
          const type = asText(sourceRecord.source) ?? 'unknown';
          warnings.push(
            SUPPORTED_TYPES.has(type)
              ? `Skipped marketplace plugin "${name}": its repository address or path is not a remote git address AgentPM accepts.`
              : `Marketplace plugin "${name}" uses source type "${type}", which AgentPM cannot install.`,
          );
          continue;
        }
        if (asText(sourceRecord.sha)) {
          warnings.push(
            `Marketplace plugin "${name}" pins a commit (sha). AgentPM does not use that pin and follows ${parsed.ref ? `ref "${parsed.ref}"` : 'the default branch'}.`,
          );
        }
        seen.add(key);
        plugins.push({
          name,
          adapter: marketplace.adapter,
          locator: parsed.locator,
          ref: parsed.ref,
          path: parsed.path,
          description: asText(record.description),
          sourceType: parsed.sourceType,
        });
      }
    }
  }

  plugins.sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      left.adapter.localeCompare(right.adapter),
  );
  return { plugins, warnings };
}
