# Changelog

All notable user-facing changes to AgentPM should be recorded in this file.

This repo uses a simple release workflow:

- each release-facing cycle updates this changelog
- each release-facing cycle bumps the workspace package versions together
- changelog and version bumps should land in the same commit when practical

## [Unreleased]

### Fixed

- `agentpm push` and `agentpm pull` no longer leave a `push-target_*` checkout in `~/.agentpm/cache/repos` after each run. The clone is temporary and is deleted when the command ends, also on error.
- The cache no longer grows without end. `agentpm remove`, `agentpm source remove` and `agentpm update` drop cache checkouts that nothing uses any more. `agentpm cache clean` (new alias `cache prune`, with `--dry-run`) also removes old revisions, empty cache folders and leftover push checkouts. It keeps everything an install, a source or a link in `~/.claude/skills`, `~/.agents/skills` or `~/.codex/skills` points to.
- `agentpm adopt <name>` and `agentpm push <name>` look in the agent skill folders and the skill library first instead of scanning the whole current folder. Run from the user home they are fast again, and a folder that cannot be read (for example `AppData\Local\ElevatedDiagnostics`) no longer fails the command.
- `agentpm push` and `agentpm adopt` leave out hidden folders inside the home skill folders, such as `~/.claude/skills/.trash` or Codex's own `~/.codex/skills/.system`. A trash copy no longer makes `push <name>` report several matches. In a git project a hidden folder inside a skill folder is left out only when git ignores it; all other hidden folders are found as before.

- `agentpm remove` no longer leaves the skill library folder behind. Removing the last install of a library skill backs the folder up to `~/.agentpm/backups/` and deletes it. While another install still uses it, the folder stays and the output lists the users. `agentpm doctor` reports folders that are already orphaned, and `agentpm doctor --fix` removes them after a backup.

## [0.12.0] - 2026-12-02

### Changed

- The public skills.sh bridge (`agentpm skills search/install/update`) is now **off by default**. AgentPM focuses on private, team, and company skills, and public skills are a supply-chain risk. Set `AGENTPM_ENABLE_SKILLS_SH=1` to turn it on. `skills list` and `skills remove` keep working so existing installs can be cleaned up. Use `npx skills add` or another skill manager for public skills.

### Added

- Plugins that a marketplace lists from another git repository (`github`, `url`, `git-subdir` sources) are now indexed and installable, for example the plugins in `anthropics/claude-code`. `agentpm update` follows the plugin repository on the marketplace `ref`, and moves to a new `ref` after `agentpm refresh`. Local paths, `file://` (unless `AGENTPM_ALLOW_FILE_PLUGIN_SOURCES=1`) and addresses with `..` are refused. `npm` sources and `sha` pins are reported, not used. See `docs/plugin-guide.md`.
- `agentpm list` shows the kind of each install, and `agentpm list --kind <skill|agent|subagent|plugin>` filters by it. `agentpm source skills` shows the kind and, for a remote plugin, its repository.

### Fixed

- An install no longer reports success while its link points into a temporary checkout that is deleted right after. AgentPM now stops with an error instead. Marketplace plugins always keep their files in the cache.
- A plugin and a skill with the same name from one source now keep separate install records.
- An annotated tag as `ref` now resolves to its commit, so an install pinned to such a tag no longer shows an update right after install.
- An install with a branch `ref` (for example `main`) could use the wrong commit when the remote also had a branch ending in the same name, such as `someone/main`. AgentPM now takes the exact branch or tag. Before, `agentpm update` could also switch the files to that other branch and then report false local edits.

- `agentpm adopt` of a skill installed from a source no longer fails when the home or temp folder sits behind a link (macOS `/var`, a Windows short name). AgentPM did not recognize its own cache link there and refused to replace it. This was the cause of the failing macOS and Windows CI runs.
- A skill installed from a source and then edited no longer loses its edits on `agentpm update`. The update warns, names `agentpm adopt <name>`, and skips the skill unless you confirm in a terminal (`--yes` does not answer).
- `agentpm push` of an edited source install first moves it to the skill library, like `agentpm adopt`, so the edits are kept and the skill no longer updates from its source. An unedited install is pushed as before. A skill that the project's `agentpm.yaml` lists is not moved: `sync` would link it back to its source, so `push` publishes the edits and says so. Registry archive installs are covered too. Installs made before this version have no recorded baseline and are not checked. `push` stops, and changes nothing, when the library already holds a different skill of the same name. Files an interpreter or the OS writes into a skill (`__pycache__`, `.DS_Store`) no longer count as edits, and an install whose cache was deleted is still repaired by `update`. Edits in a shipped `dist/` folder and a changed symbolic link count as edits, also when `push` compares the install with the library copy. A `push` that is bound to fail (registry target) no longer moves the install first.

## [0.11.0] - 2026-11-17

### Added

- `agentpm install --target claude,codex,generic` (or `--target all`) installs one source skill for several agents in one step. The skill does not need a native layout for each agent: a skill from a plain `skills/` folder is linked into every agent's skill folder, all pointing at the same checkout, so one update refreshes them all. Without `--target`, a skill keeps its own layout as before.
- `agentpm source remove` no longer refuses when skills were installed from the source. It asks whether to keep the skills or remove them too (`--keep-installs`, `--remove-installs`). Detached installs link again when the same source is re-added.
- Commands that need a choice (scope, source, agents) now explain what to pass instead of ending in a dead-end error.
- The skill security check sends moving content from a known installer (Homebrew, nvm, rustup, uv, bun, deno, pnpm) or a trusted publisher to REVIEW instead of REJECT. `skill-trust.json` can add or remove installers and publishers.
- `agentpm push` now surfaces **managed library skills** as push candidates. A skill brought under management with `agentpm adopt` (which lives in the canonical library, not the current workspace) can now be selected and published to a vault from any workspace — e.g. `agentpm push <skill-name>` or by ticking it in the interactive picker.

### Fixed

- A new install no longer fails with `UNIQUE constraint failed: installs.target_path` when an install record for the same folder already exists under another id, for example from the same repository added under another address. The new record replaces the old one.
- One source per Git repository: the same repository under another address (ssh, https, `github:`) stays one source, so its skills are not listed twice. Source names are readable. `agentpm doctor --fix` merges duplicate sources when there are no errors.
- `agentpm adopt`, `remove` and `update` no longer lose or strand skills. `adopt` never adopts from AgentPM's cache and takes over same-scope installs.
- The `github:owner/repo` shorthand is expanded before `git ls-remote`.
- The skill security check no longer reports remote exfiltration for the word "website" in prose and closes several bypasses.
- The interactive `agentpm push` picker no longer pre-selects every skill. Previously a bare `agentpm push` opened with all entries checked, so confirming pushed everything — effectively `--all`. The picker now starts with nothing selected so you opt into each skill (press `a` to select all, `n` for none). Skill selection in the interactive install flow behaves the same way; choosing which agents to install into still defaults to all.
- `agentpm pull` is now version-aware: a skill whose content matches the library copy and is already linked into the chosen agents is left untouched and reported as skipped, instead of being recopied or triggering a replace prompt. The CLI now reports which skills were updated versus already up to date.
- `agentpm push` deduplicates candidates by resolved content, so a managed skill that appears both as an on-disk link and a library install no longer aborts `--all` with a canonical-destination collision.

### Security

- Pinned Git revisions are now verified. A remote whose default branch was named `FETCH_HEAD` could make AgentPM install the branch tip instead of the pinned commit, and cache it under the pinned SHA. AgentPM now checks out the pinned object id detached, compares `HEAD` with the pin, re-verifies cached releases before reuse, and removes the release folder on a mismatch. Locators, refs and revisions that start with `-` are rejected, and `--` is passed to `ls-remote`, `clone` and `fetch`. `simple-git` is now `^3.36.0`.
- `agentpm skills search` and query installs no longer run `npx skills`. The bridge now calls the public skills.sh search endpoint over HTTPS. This removes an unpinned npm package that ran with the full environment (including registry tokens), and it removes the `cmd.exe` call on Windows. Results that contain control characters, or that are not `owner/repo@skill` selectors, are dropped. `AGENTPM_SKILLS_SH_URL` can point the bridge at a mirror.

## [0.10.0] - 2026-08-22

### Added

- **Self-hosted registry server** (`agentpm registry serve`): a dependency-free Node HTTP server with SQLite-backed users, API tokens, and skills. It supports roles (admin/publisher/reader), public/private skill visibility, versioned skill/plugin archives, a compatible `/index.json`, and an embedded web UI for browsing, searching, curation, and user/token management. New CLI: `agentpm registry serve/login/logout/whoami/publish/user`.
- **Registry publish/subscribe over archives**: registry index entries may reference a JSON skill **archive** (format v1) instead of a Git repo. `agentpm registry publish <folder>` packs a skill or plugin, auto-bumps the patch version, and installs flow through the normal adapter/link/update pipeline. Credentials are stored per registry origin via `agentpm registry login` (env `AGENTPM_REGISTRY_TOKEN[_<HOST>]` still take precedence).
- **Claude Code and Codex plugin support**: repositories with `.claude-plugin/plugin.json` (Claude Code) or `.codex-plugin/plugin.json` (Codex) — or a matching marketplace manifest — are indexed as a new `plugin` entry kind. Installing one (`--target claude|codex`) lands under `<scope>/.agentpm/plugins/<agent>/plugins/<name>` and maintains that host's native marketplace manifest there (`.claude-plugin/marketplace.json` for Claude, `.agents/plugins/marketplace.json` for Codex), so each host consumes the folder natively. Install ids now include the adapter, so the same name can be installed for two agents.
- `agentpm guide` prints a compact, agent-oriented reference for discovery, installs, plugins, the team contract, and the self-hosted registry.
- `agentpm install` gained a `--kind <skill|agent|subagent|plugin>` filter, and when a name resolves to more than one entry (e.g. a skill and a plugin, or the same name for two agents) it now offers an interactive picker or, non-interactively, errors with the `--kind`/`--target` filters that select one — instead of silently picking the first match.

### Fixed

- `agentpm update` now reuses each install's cache key and registers the materialized release, so revision-pinned installs (e.g. from `agentpm sync`) are no longer deleted by a later `agentpm cache clean`.
- Service status messages are written to stderr, so `--json` output on stdout stays machine-parseable for `source add`, `install`, `skills install`, and `sync`; `update`/`skills update`/`doctor` no longer interleave human output before their JSON, and `doctor --fix --json` returns planned fixes without requiring a TTY.
- `agentpm doctor` no longer reports registry-archive installs as missing local content; duplicate registry entry names surface a clear error instead of a raw SQLite failure; archive installs from one-off `--from` sources now detect new versions.
- Registry index archive URLs are root-absolute so `/v1/index.json` resolves correctly, and `--target` is accepted case-insensitively everywhere.

### Security

- Skill archive versions and Claude Code plugin names are validated so a malicious archive or repository cannot write or link outside the intended directory; the publish handler adds a path-containment check.
- Registry login verifies passwords off the event loop and throttles repeated failures; the CLI strips the bearer token on cross-origin redirects and masks the interactive password prompt.

## [0.9.2] - 2026-06-30

### Added

- Added a README prompt and command recipe for AI agents to install and operate AgentPM without TTY menus, using explicit selectors, `--yes`, `--all`, and `--json`.
- Updated quickstart command recipes so `agentpm quickstart --json` returns non-interactive, agent-safe commands.

## [0.9.1] - 2026-06-29

### Fixed

- Prevented `agentpm adopt <name>` from replacing an existing canonical library skill with a self-link when the command is run from `AGENTPM_HOME`; re-adopting a library skill now only links it into the selected agent targets.
- Restored the documented `agentpm push --all` CLI flag so canonical mass-push workflows can run without the interactive multi-select prompt.
- Added `--target`, `--scope`, and `--path` filters to `agentpm remove` and `agentpm skills remove` so agents can remove one duplicate install without a TTY picker.

## [0.9.0] - 2026-06-10

### Added

- Bare GitHub repository shorthand such as `travelhawk/skills-vault` is now accepted anywhere AgentPM accepts Git source or target locators, and AgentPM now stores that shorthand canonically as `github:travelhawk/skills-vault`.
- `agentpm target add` now accepts a locator without an explicit target id in interactive shells, then prompts for a target name with a default suggestion derived from the repository name.

### Changed

- `agentpm --help` keeps the overview examples, while subcommand `--help` pages now show examples tailored to the command being viewed instead of the same global example block.

## [0.8.0] - 2026-06-10

### Added

- Added a canonical local **skill library** at `~/.agentpm/skills/` (under `AGENTPM_HOME`). It is the single source of truth for managed skills: every agent's native skill directory is a symlink back to the library, so a skill is stored once and updates propagate to every agent.
- Added `agentpm pull [skills...] --from <target>` to fetch canonical skills from a target repository and materialize them into your coding agents. Pull auto-detects which agents are present (`.codex`, `.claude`, `.agents`) and lets you multi-select which ones to install into (defaulting to all detected); pass `--target codex,claude,generic` to choose explicitly or `--yes` to skip the prompt.
- Added `agentpm adopt <skillOrPath>` to bring a skill that already lives in one agent (e.g. `.claude/skills/...`) under AgentPM management: it moves the content into the library, replaces the original with a managed symlink, and fans the skill out to the other agents.
- Added a `.claude/skills` native layout so Claude skills are detected and installed alongside Claude agents (`.claude/agents`).

### Changed

- **Push now normalizes to a canonical `skills/<name>` form by default** instead of preserving native target-relative paths. This keeps shared repositories tidy and lets the same repo be pulled into any agent. Use `agentpm push --preserve-layout` to keep the old native-path behavior (`.codex/skills/...`, `.claude/...`).
- **The `skill` kind now transforms across agents**: installing or pulling a skill with `--target codex|claude|generic` materializes it into that agent's native skill root (`.codex/skills`, `.claude/skills`, `.agents/skills`) regardless of the source layout. Previously plain `skills/` sources were always forced into `.agents/skills`. Nested skill collections keep their sub-path under the chosen root. Agent and subagent layouts are unchanged.

## [0.7.0] - 2026-05-26

### Changed

- Push targets are now global-only. `agentpm target add`, `target default`, `target remove`, and `push` resolve targets from global AgentPM config instead of project `agentpm.yaml` targets.
- Direct `agentpm install --from ...` and `agentpm skills install <repo-or-url>` flows can now continue as one-off installs without permanently adding the repository as an AgentPM source; when `agentpm.yaml` exists, the resolved source is still persisted there for later `sync`.
- `agentpm skills install` now accepts plain queries such as `agentpm skills install typescript` and opens an interactive picker, while search output highlights the exact installable selector more clearly.
- Source add, install, provider install, and push flows now show cleaner AgentPM-owned status updates instead of leaking raw internal progress.
- The packaged CLI bootstrap no longer uses top-level await, so Ctrl+C during startup no longer shows Node's unsettled top-level await warning.

### Fixed

- Push documentation and help now consistently describe native-layout preservation, so `.codex`, `.agents`, and `.claude` paths remain in their original format when published.

## [0.6.1] - 2026-05-25

### Added

- Added a GitHub Actions npm publish workflow for the public `@travelhawk/agentpm` CLI package, restricted to `master` and using the `NPM_TOKEN` repository secret with npm provenance.
- Added npm-ready scoped CLI package metadata, README and license packaging, npm-focused install instructions, and README badges for npm, license, CI, and publish status.

### Changed

- Internal `@agentpm/*` workspace packages are now marked private while the CLI package bundles runtime internals for global npm installs.
- Repository-local global install commands are now documented as development-only workflows.

## [0.6.0] - 2026-05-21

### Changed

- `skillshub.wtf` is no longer treated as a built-in registry adapter or shorthand source. Smaller registries should be added through static `registry:<url-or-path>` indexes instead.
- `skills.sh` remains the built-in public registry integration and now stands alone beside static local or HTTP registry indexes under the `registry` source kind.
- First start now offers `skills.sh` as the default public registry only when a `SKILLS_SH_API_KEY` or `SKILLS_API_KEY` is already configured.
- Added a no-key `skills.sh` CLI bridge with `agentpm skills search` and `agentpm skills install`, so public discovery/import can reuse the official `npx skills` workflow without changing AgentPM's private-first Git install model.
- Added `agentpm skills list`, `agentpm skills update`, and `agentpm skills remove` so provider-backed installs can be managed through the same bridge workflow after import.
- Provider-backed installs saved into `agentpm.yaml` now persist the resolved syncable source plus optional `skills.sh` provenance, so later `agentpm sync` works without the bridge.

## [0.5.1] - 2026-05-21

### Changed

- `agentpm install --project` and `agentpm install --workspace` no longer create `agentpm.yaml` automatically when a repo has not opted into contract mode yet.
- `agentpm init` is now the explicit way to create `agentpm.yaml` from current local installs, while later project and workspace installs update the existing manifest automatically.
- Docs now distinguish local package-manager installs from manifest-backed repo sync workflows.
- Git-backed source installs and `agentpm push` now suppress raw Git progress output, show AgentPM-owned status messages instead, and reuse cached target checkouts across repeated pushes.

## [0.5.0] - 2026-05-19

### Added

- `agentpm source skills` (alias `agentpm source entries`) to list installable skills from a configured source or a direct repo locator, with optional `--target`, `--refresh`, and `--json` output.
- `agentpm install --from <source-or-repo>` to install directly from a configured source, GitHub shorthand, Git URL, SSH URL, or local folder without forcing a separate search step first.
- Interactive direct-repo install selection for multi-skill repositories, plus `--add-source` for explicit source persistence in non-interactive workflows.

### Changed

- Git source indexing now reuses the persistent checkout cache when possible, so `source add` followed by install no longer duplicates the remote checkout in the common Git-backed flow.
- CLI help and getting-started docs now show the smoother source-listing and direct-repo install workflow.
- `file://` repository locators are now treated as Git sources.
- Workspace package versions were aligned to `0.5.0`.

## [0.4.0] - 2026-05-18

### Added

- `agentpm search --refresh` to refresh configured source indexes before searching, plus stale-index guidance when normal search returns no matches.
- Push target default management with `agentpm target add --default`, `agentpm target default`, and interactive default selection during `agentpm push`.
- `agentpm cache clean --dry-run` to preview unused Git checkout cache removals.
- `agentpm doctor --fix` can now remove stale install records when generated skill folders were deleted outside AgentPM.

### Changed

- Plain `skills/<name>` generic sources now install into `.agents/skills/<name>` so synced project skills are immediately usable by `.agents` runtimes.
- Cache, help, doctor, and update CLI output now explains outcomes and next actions more clearly.
- Workspace package versions were aligned to `0.4.0`.

### Fixed

- `agentpm doctor` no longer reports a duplicate missing-cache error for an install whose target path is already missing.
- `agentpm update` now prints an explicit success summary after applying changes.

## [0.3.0] - 2026-05-18

### Added

- `agentpm refresh` and `agentpm update --refresh` to rebuild local source indexes from configured registry, Git, and local sources.
- Interactive `agentpm update` previews that ask for confirmation before applying available skill updates.
- `agentpm cache clean` to remove unused repository cache roots while preserving source indexes for search.
- `agentpm doctor --fix` safe-fix planning for unreachable unused sources, including a second confirmation before applying changes.
- Regression coverage for Git source refresh, commit-pinned installs, cache cleanup, doctor fixes, and push flows.

### Changed

- Git cache materialization now lives under `cache/repos/` for a more explicit cache layout.
- Workspace package versions were aligned to `0.3.0`.

### Fixed

- PNPM/Vitest push tests no longer fail from a `packages/core` runtime import of `simple-git`; core push now uses the existing Git command runner.

## [0.2.2] - 2026-05-17

### Added

- Contributor governance documents, PR template, security policy, changelog, and GitHub Sponsors funding metadata.
- A repo-local GodMode operating contract in `AGENTS.md` for governance preflight, role routing, validation gates, and release-impact reporting.

### Changed

- Repository governance now requires release-facing cycles to update both the changelog and workspace package versions.

## [0.2.1] - 2026-05-17

### Added

- Interactive multi-select for `agentpm push`, including select-all and select-none controls in TTY mode.

### Changed

- `agentpm push` now resolves local skills and agents by name or path, preserves native target-relative layout in the destination repository, and handles empty Git remotes correctly.
- Git-backed remote operations now use an interactive runner that works with SSH passphrase prompts and private remotes more reliably.

## [0.2.0] - 2026-05-17

### Added

- Push target management commands and project/global target configuration.
- Project-aware `agentpm.yaml` support with detailed skill objects, source binding, target selection, sync, resolve, and doctor coverage.
- Layered multi-source resolution across local folders, Git repositories, static registries, private registries, and SkillsHub.
- Smoke-test coverage for end-to-end CLI behavior and registry-backed project sync flows.

### Changed

- The CLI received a broader UX overhaul, including improved inspect, install, and push-oriented flows.
- Git push fallback support was added for non-Git local folders targeting Git remotes.
- Registry loading and compatibility handling expanded to cover newer adapter and target semantics.
- Package versions were aligned to `0.2.0` across the publishable workspace.

## [0.1.0] - 2026-05-10

### Added

- Initial AgentPM release with CLI commands, workspace packages, adapter detection, registry support, config handling, tests, docs, and CI.

### Changed

- SQLite storage was later migrated from `better-sqlite3` to built-in `node:sqlite` during the early `0.1.x` development cycle before the `0.2.0` version line.
