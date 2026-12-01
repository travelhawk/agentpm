# Plugin Guide (Claude Code and Codex)

AgentPM indexes and installs **Claude Code** and **Codex** plugins alongside
skills and agents.

## Detection

A source repository exposes plugins when it contains a per-agent manifest or
marketplace:

| Agent | Plugin manifest | Marketplace manifest |
|-------|-----------------|----------------------|
| Claude Code | `.claude-plugin/plugin.json` | `.claude-plugin/marketplace.json` |
| Codex | `.codex-plugin/plugin.json` | `.agents/plugins/marketplace.json` (and `api_marketplace.json`) |

For each plugin directory, the manifest `name` wins over the folder name.
Marketplace manifests are also read: plugins listed with a local relative-path
source are indexed too. Claude uses a string source (`"./plugins/foo"`); Codex
uses an object source (`{ "source": "local", "path": "./plugins/foo" }`).

### Plugins from other repositories

A marketplace can list plugins that live in another git repository. AgentPM
indexes these too, as plugins of the marketplace source:

| Marketplace source | Example | Cloned from |
|--------------------|---------|-------------|
| `github` | `{ "source": "github", "repo": "owner/repo", "ref": "main" }` | the repository root |
| `url` | `{ "source": "url", "url": "https://host/owner/repo.git" }` | the repository root |
| `git-subdir` | `{ "source": "git-subdir", "url": "...", "path": "plugins/foo", "ref": "main" }` | the folder `path` |

```bash
agentpm source add github:anthropics/claude-code   # a marketplace repository
agentpm source skills claude-code                   # lists local and remote plugins
agentpm install code-review --project              # clones the plugin repository
```

`agentpm source skills` shows the plugin repository next to each remote entry.
The install record keeps that repository and the marketplace `ref`, so
`agentpm update` follows the plugin repository on that ref. When the
marketplace names a new `ref` (for example the next version tag), run
`agentpm refresh` and then `agentpm update`: the update moves to the new ref.
Re-indexing also picks up plugins added to the marketplace later. If the
marketplace moves a plugin to another repository or folder, `update` warns and
keeps the old one; install it again to switch.

Limits:

- Only remote git addresses are followed: `https://`, `ssh://`, `git@host:`,
  or a GitHub `owner/repo`. A local path, `http://`, an address with a `.` or
  `..` segment, and a `path` that leaves the repository (`..`, absolute) are
  refused, so a marketplace from an untrusted repository cannot point AgentPM
  at a repository on your machine. `file://` is refused too, unless you set
  `AGENTPM_ALLOW_FILE_PLUGIN_SOURCES=1` (for a local mirror or tests).
- `npm` and other source types are not installed. `agentpm source add` and
  `agentpm inspect` name each skipped plugin.
- A `sha` pin in the marketplace entry is not used; AgentPM follows `ref` and
  prints a warning when indexing.
- A plugin folder without its own `plugin.json` installs as well, because the
  marketplace entry describes it.

A repository that carries **both** manifests yields one plugin entry per agent,
so you can install it for Claude Code and Codex independently. Plugin entries
use the `plugin` kind; the entry's agent (`claude`/`codex`) is chosen with
`--target`.

### Name clashes with a skill

A repo can contain a skill and a plugin (or two entries for different agents)
that share a name. `agentpm install <name>` then resolves to more than one
entry: interactively it shows a picker labeled by kind and agent; non-interactively
it fails with a clear error. Disambiguate with `--kind <skill|agent|subagent|plugin>`
and/or `--target <codex|claude|generic>`:

```bash
agentpm install widget --kind plugin --target claude
agentpm install widget --kind skill
```

## Installation model

`agentpm install <plugin> --target claude|codex` places the plugin at
`<scope>/.agentpm/plugins/<agent>/plugins/<name>` (a managed link into the
AgentPM cache, like every other install). AgentPM also maintains the agent's
native marketplace manifest in that root, so the folder is a valid **local
marketplace** for that agent:

- Claude Code → `<scope>/.agentpm/plugins/claude/.claude-plugin/marketplace.json`
- Codex → `<scope>/.agentpm/plugins/codex/.agents/plugins/marketplace.json`

Enable an installed plugin natively:

```bash
# Claude Code
claude plugin marketplace add <scope>/.agentpm/plugins/claude   # once per scope
claude plugin install <name>@agentpm            # global scope
claude plugin install <name>@agentpm-<folder>   # project scope

# Codex
codex plugin marketplace add <scope>/.agentpm/plugins/codex     # once per scope
codex plugin add <name>@agentpm                 # global scope
codex plugin add <name>@agentpm-<folder>        # project scope
```

The exact enable command (with the resolved marketplace name) is printed after
each plugin install.

AgentPM never writes to `~/.claude/plugins`, `~/.codex/config.toml`, or either
host's settings — the host stays the source of truth for enablement, AgentPM
stays the source of truth for content, updates, and provenance.

## Listing, updating and removing

- `agentpm list` marks plugins with `plugin` (and agents, subagents by their
  kind); `agentpm list --kind plugin` shows only plugins. `--kind` also takes
  `skill`, `agent`, `subagent`. `--json` adds a `kind` field.

- `agentpm update --yes` refreshes plugin content and rewrites the affected
  marketplace manifest so its versions/descriptions stay in sync.
- `agentpm remove <name> --target <agent>` removes the managed link and
  rewrites the marketplace manifest (the manifest disappears when the last
  plugin for that agent is removed).

## Publishing plugins to a registry

`agentpm registry publish ./my-plugin` detects `.claude-plugin/plugin.json` or
`.codex-plugin/plugin.json` and publishes the folder as a `plugin`-kind archive.
Installing it from the registry restores the same layout and marketplace
behavior for the detected agent.

## Not managed by AgentPM

AgentPM materializes plugin **content** and the local marketplace manifest. It
does not run `claude plugin` / `codex plugin` for you, and it does not toggle a
plugin's enabled state in the host's own config — run the printed enable
commands for that.
