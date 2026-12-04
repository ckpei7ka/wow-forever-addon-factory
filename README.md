# WoW Forever Addon Factory

**English** | [Русский](README.ru.md) | [简体中文](README.zh-CN.md) | [Español](README.es.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | [Português (BR)](README.pt-BR.md) | [日本語](README.ja.md)

A research-first factory for **World of Warcraft: Forever** addons (client `1.60.1`, TOC `## Interface: 16001`, Lua 5.1, mainline API). It covers the full lifecycle:

```
intake -> research -> analysis -> develop -> test -> version -> deploy -> verify -> document
```

The factory is the tooling, the template, the gates and the agent instructions. Every addon it produces is meant to live in its **own** GitHub repository and be published to CurseForge (Forever) and optionally Wago.

The core rule: **prove the addon does not already exist before writing it.** If a similar addon already works on Forever, it is cheaper to adopt, extend or fork it than to rebuild it. The decision and its rationale are stored in `analysis.json`, not in a chat message.

**The pipeline hard-stops** when a similar Forever addon is found (`blocked`, not failed): `develop` writes nothing until you adopt/extend/fork it or pass `--build --reason "why this must be new"`.

If a search source is unreachable (no `CURSEFORGE_API_KEY`, rejected GitHub token), research also stops instead of pretending the idea is unique; `--allow-partial` explicitly accepts an incomplete duplicate check.

> Status: `0.1.0`, early. The CLI, MCP schemas and vault format may still change. Dry-run paths are tested; live publishing requires your own credentials.

---

## Why this exists

Most addon generators stop at "here is a Lua file". This one treats an addon like a small release: it researches prior art, classifies Forever compatibility, gates the scaffold, lints Lua 5.1, packages a valid zip, bumps versions, publishes through the GitHub API, re-verifies the artifact and writes a linked knowledge base of every failure it has seen.

| Layer | Where | What it does |
|---|---|---|
| Deterministic core | `core/` | TOC parsing, Lua 5.1 lint, XML validation, packaging, semver, GitHub API, CurseForge API, research, audit, run state |
| Pipeline CLI (`waf`) | `pipeline/` | Stages, gates, artifacts, human and agent commands |
| MCP server | `mcp-server/server.mjs` | 24 stdio tools, 2 resources and 4 prompt templates with titles, annotations and schema validation: research, develop, test, deploy, document, route models, check skills |
| Addon template | `templates/addon/` | TOC 16001, Lua skeleton, `.pkgmeta`, GitHub CI + release workflow |
| Agents | `agents/` | Roles, ownership boundaries, handoff protocol |
| Skills | `skills/` | MCP-first stage instructions with generated references and evals; `waf skills check` detects installed-copy drift |
| Obsidian vault | `vault/` (generated) | Linked graph of runs, addons, releases, diagnostics and gate errors |
| Docs | `docs/` | Platform, pipeline, GitHub Actions, CurseForge, MCP, model routing, ADRs |

## Requirements

- **Node.js 20+** and npm. That is the only hard requirement.
- Optional: `git` for local changelogs/tags, Python 3.9+ or `uv` for `addon-auditor`, a local WoW Forever install for smoke checks.
- No credentials are needed for dry-run. Live GitHub/CurseForge publishing needs tokens from environment variables; see [Configuration](#configuration).

## Quick start

```bash
git clone https://github.com/<your-login>/wow-forever-addon-factory.git
cd wow-forever-addon-factory
npm install
cp .env.example .env        # optional; fill in only for live publishing
```

Create a run and let the pipeline drive it:

```bash
# 1. Capture the idea and acceptance criteria.
node pipeline/cli.mjs init my-addon \
  --name "MyAddon" \
  --description "A small quality-of-life addon for WoW Forever." \
  --must-have "feature one" \
  --must-have "feature two"

# The run id is printed, e.g. 20261127-my-addon.
# 2. Run every stage. Stops at the first failed gate.
node pipeline/cli.mjs run 20261127-my-addon
```

`waf run` stops on the first failed gate and prints the command to re-run that stage. Deployment is **dry-run by default**: nothing is created or uploaded without `--live`.

The generated addon goes to `addons/<AddonName>/` (git-ignored in this repository). A complete generated example is shipped in [`examples/ForeverHello`](examples/ForeverHello) so you can inspect the expected output without running anything.

### Individual stages

```bash
waf init       <slug> --name "Title" --description "..." --must-have "..."
waf research   <run-id> --query "cooldown timer" --directory-pages 6
waf analysis   <run-id> [--build --reason "..."]            # --build = consciously build new
waf develop    <run-id> --owner <gh-user>    # scaffold; --source <dir> to port
waf test       <run-id> [--strict]
waf version    <run-id> --bump minor --notes "- Added ..."
waf deploy     <run-id> --owner <gh-user> --curse-id 123456 [--live]
waf verify     <run-id>
waf document   <run-id> [--vault ./vault]    # linked Obsidian notes
waf document   --all                         # rebuild the whole vault
waf knowledge  "<symptom>" [--limit 20]      # search known errors before re-diagnosing
```

Here `waf` means `node pipeline/cli.mjs`. Install it globally with `npm link`, or use `npm run waf -- <args>`.

Other useful commands:

```bash
waf list                    # all runs
waf status <run-id>         # run.json summary as JSON
waf next <run-id>           # next stage and exact command
waf doctor                  # environment and credential readiness
waf platform                # Forever constants and rules
npm test                    # node:test suite (45 tests)
npm run agents -- matrix    # agent role -> provider/model routes
```

## Pipeline and gates

| Stage | What happens | Key gates | Artifact |
|---|---|---|---|
| **intake** | Idea, must-have criteria, addon name, target Interface | `name`, `feature_spec`, `must_have`, `interface_target` | `run.json`, `spec.json` |
| **research** | CurseForge API, GitHub Search, Forever catalogs | `sources_attempted`, `candidates_found`, `forever_classified`, `coverage_complete`, `duplicate_screened` | `research.json` |
| **analysis** | Forever compatibility, requirement coverage, maintenance, license | `decision` (adopt/extend/fork/build), `rationale`, `no_existing_addon`, `forever_supported` | `analysis.json` |
| **develop** | Scaffold from the template or copy existing sources | `toc_present`, `toc_interface` = 16001, `toc_files`, `lua_lint`, `xml_valid` | `develop.json`, addon |
| **test** | Built-in audit plus external `addon-auditor` when available; builds the zip | `audit_errors`, `package_build`, `zip_toc`, `zip_interface` | `test.json`, `dist/*.zip` |
| **version** | Semver, `## Version` in every TOC, changelog from git | `semver`, `toc_updated`, `changelog` | `version.json` |
| **deploy** | GitHub repo + push over HTTPS API, tag/release, CurseForge upload | `github`, `curseforge`, `tag`, `live_confirmed` | `deploy.json` |
| **verify** | Re-check zip/TOC, GitHub and CurseForge state | `zip_interface`, `zip_installable`, `github_reachable`, `curseforge_tracked` | `verify.json` |
| **document** | Obsidian graph: run, addon, release, gate errors, stage diagnostics | `vault_ready`, `notes_written`, `diagnostics_logged`, `errors_indexed`, `links_resolve` | `document.json`, `vault/` |

Run state lives in `runs/<YYYYMMDD>-<slug>/run.json`: statuses, attempts, gates, events. Gates are executable checks, not prose in a prompt; a failed gate stops `waf run`.

## Generated addon

The template produces:

- `## Interface: 16001` TOC with `## Version`, `## SavedVariables` and optional `## X-Curse-Project-ID` / `## X-Wago-ID`.
- Lua 5.1 files with a small event/utility layout, no `goto`, `//`, bitwise operators, `loadstring`, `RunScript` or `require`.
- Lua 5.1 lint plus XML well-formedness checks, including secure-template rules.
- `tools/validate.py` and `tools/package.py` for local/CI checks.
- `.pkgmeta`, `LICENSE`, `README.md`, `CHANGELOG.md`.
- `.github/workflows/ci.yml` and `release.yml` (BigWigsMods/packager pinned to `v2.7.0`, packaged with `-g 1.60.1`).
- A zip with exactly one top-level folder and a valid Forever TOC.

## Forever platform constraints

These are enforced by the core and documented in [docs/forever-platform.md](docs/forever-platform.md):

- Lua **5.1** only. No `goto`, `//`, bitwise operators, `loadstring`, `RunScript`, `require`, `io.*` or dangerous `os.*`.
- **Secret values**: in combat some numbers cannot be compared or added. Check `issecretvalue`, and make UI survive `nil`.
- **Realm ID** may be empty. Never build unique keys without a fallback.
- **Protected actions** only through secure templates.
- Install path: `World of Warcraft/_forever_/Interface/AddOns/<Addon>`.
- Client `1.60.1`, Interface `16001`, CurseForge game version type id `88568`.

## MCP server

The server is a thin stdio transport over the same stages as the CLI. It returns JSON and never executes arbitrary code.

```bash
node mcp-server/server.mjs   # stderr: "wow-addon-factory MCP server ready (24 tools, 2 resources, 4 prompts)"
```

Register it in `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (see [docs/mcp-setup.md](docs/mcp-setup.md) for the full snippet, including the `name` vs `serverName` rule):

```yaml
- insert:
    - id: mcp-wow-addon-factory
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        transport: stdio
        serverName: wow_addon_factory
        command: node
        args: ["mcp-server/server.mjs"]
        cwd: /path/to/wow-addon-factory
        env:
          GITHUB_OWNER: your-github-login
        toolCallTimeoutMs: 180000
        failOnStartupError: false
```

Tools appear as `mcp__wow_addon_factory__*` in a new session. Live operations require `dryRun: false` (publish tools) or `live: true` **and** `confirmLive: true` (stage tools). Full tool list: [docs/mcp-tools.md](docs/mcp-tools.md).

The tool list, titles, annotations and input schemas are generated into [docs/mcp-contract.json](docs/mcp-contract.json) and [docs/mcp-tools.md](docs/mcp-tools.md); `waf docs check` fails when either drifts from `mcp-server/server.mjs`.

Besides tools, the server exposes read-only resources — `waf://contract` (platform, rules, stages and tool surface), `waf://runs` and `waf://runs/{id}` — and four review prompts (`research-review`, `analysis-review`, `test-review`, `release-checklist`) that carry the gates and, when a run id is passed, its current `run.json` state. Resources and prompts are generated into the same docs, and `test/mcp-protocol.test.mjs` drives them through an in-memory MCP client.

## Reliability

- **Concurrent stage calls are serialized.** `run.json` is read-modify-written under an exclusive lock file (`core/lock.mjs`): a second writer waits, a lock left by a dead process is reclaimed, and a timeout names the holder. Writes go through a temp file + rename, so a crash cannot leave half a JSON document.
- **Release zips are byte-reproducible.** `core/package.mjs` sorts entries and writes a fixed 1980-01-01 DOS timestamp, so rebuilding the same tree yields the same SHA256; `npm test` asserts it.
- **Routing is advisory.** `waf_agent_route` returns `advisory: true`: the server never spawns agents, it only resolves the route a caller must pass to DSH or AgentTeams.

## Skills

The seven skills in `skills/` are the agent-facing entry point: MCP-first instructions for each stage, with the exact gates that must pass, the fallback CLI commands, generated `references/` and `evals/evals.json`. The server itself is the source of truth for tool names and arguments:

```bash
waf skills list                 # repo skills, descriptions and sizes
waf skills check                # compare installed copies with the repo (exit 1 on drift)
waf skills install --force      # copy to $DSH_HOME/skills and write the manifest
waf docs check                  # generated docs and skill references are current
waf eval --list                 # eval suites: expected first tool, required facts, forbidden claims
waf eval check                  # validate every evals.json against waf-skill-eval/v1
waf eval wow-forever-research --responses answers.json   # score recorded answers
```

`waf eval` never calls a model: it scores a recorded transcript (case id → `text`/`tools`) against the expectations, so the result is reproducible. A missing answer fails the case instead of passing silently; recording the answers is the caller's job (CI or another harness).

`waf doctor` reports skill drift. Installing into `$DSH_HOME/skills` writes outside the repository, so a sandbox that only allows the workspace needs explicit permission for that one command.

## Obsidian knowledge vault

`waf document` writes a linked graph to `./vault` (override with `--vault <dir>` or `WAF_VAULT_DIR`):

- **Addon** is a hub note: runs, releases, diagnostics, open errors.
- **Run** links addon, current release, the gate-error table and its diagnostics.
- **Release** links addon, run, previous/next release, and the errors and diagnostics attached to that version.
- **Error** notes accumulate occurrences and link to the addon, release and diagnostic that produced them.
- **Diagnostic** notes describe a stage attempt and start with a `## Связи` (Links) section.

Generated blocks are delimited by `<!-- waf:start -->` / `<!-- waf:end -->`; anything you write outside them survives re-generation. `waf document --all` rebuilds all runs after a factory/template update. More: [docs/obsidian.md](docs/obsidian.md).

## Agent roles and model routing

The factory ships eight roles: `orchestrator`, `researcher`, `analyst`, `developer`, `tester`, `release-manager`, `deployer`, `documentarian`. Each role has an ownership boundary and a handoff contract in [docs/agent-roles.md](docs/agent-roles.md).

Routing lives in [`config/agent-models.json`](config/agent-models.json): cloud DeepSeek for long-context orchestration/analysis, local Ollama models for mechanical roles, with declared fallbacks. Inspect it with:

```bash
npm run agents -- matrix
node core/agent-models.mjs check --ollama
```

A local route is optional. If you have no Ollama, set cloud models in the config or use the CLI without spawning agents.

## Configuration

Copy `.env.example` to `.env` and fill only what you need:

| Variable | Purpose |
|---|---|
| `GITHUB_TOKEN` | GitHub PAT with repository creation/contents permissions (live publish) |
| `GITHUB_OWNER` | Default GitHub login/owner for published addons |
| `CURSEFORGE_API_KEY` | Read-only CurseForge Core API key (research/verification) |
| `CF_API_TOKEN` | CurseForge author upload token (live upload, **not** the API key) |
| `CURSEFORGE_PROJECT_ID` | Default numeric CurseForge project id |
| `WAGO_API_TOKEN` / `WAGO_PROJECT_ID` | Optional Wago Addons publishing |
| `WOW_FOREVER_PATH` | Optional local WoW Forever install for smoke checks |
| `WAF_VAULT_DIR` | Optional default vault directory |

Secrets are read from the process environment only; MCP schemas never accept tokens as arguments. `.env` is git-ignored. Never paste tokens into issues, commits or logs.

## Safety model

- **Dry-run is the default.** `waf deploy` and the MCP publish tools do nothing destructive unless you pass `--live` / `dryRun: false`.
- **Live needs explicit confirmation.** Stage tools require both `live: true` and `confirmLive: true`.
- **First CurseForge file is manual.** A project only passes moderation after the first file is uploaded in the dashboard. Use `--first-upload-manual`, then `--manual-upload-confirmed`.
- **One owner per stage.** A tester does not edit code, a developer does not sign off their own release, a deployer does not approve their own deploy.
- **Redaction.** Error messages pass through a token redactor. Do not log the whole environment.

## Tests and CI

```bash
npm test          # node:test, 45 tests, no network required
npm run test:ci   # same suite for CI
```

The suite covers TOC parsing, Lua/XML validation, semver, changelog, packaging, research merging, the vault graph (including broken-link checks), agent routing, the MCP tool registry (titles, annotations, closed schemas, argument validation), the path guard, skill source validation, skill drift/install/repair and the generated docs snapshot. Tests use temporary directories; the only fixture is [`examples/ForeverHello`](examples/ForeverHello). GitHub Actions runs the suite on Ubuntu and Windows with Node 20 and 22 via [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Repository layout

```
wow-addon-factory/
  core/             # deterministic core (ESM, no build step)
  pipeline/         # CLI and stages
  mcp-server/       # stdio MCP server
  templates/addon/  # new-addon template
  examples/         # generated sample addon
  addons/           # your generated addons (git-ignored)
  runs/             # run state and artifacts (git-ignored)
  vault/            # Obsidian knowledge base (git-ignored)
  agents/           # role instructions
  skills/           # agent skills
  docs/             # docs and ADRs
  test/             # node:test + MCP smoke input
```

## Documentation

- [Architecture](docs/architecture.md)
- [Pipeline and gates](docs/pipeline.md)
- [WoW Forever platform](docs/forever-platform.md)
- [MCP tools](docs/mcp-tools.md)
- [MCP setup](docs/mcp-setup.md)
- [MCP publishing](docs/mcp-publishing.md)
- [Changelog](CHANGELOG.md)
- [GitHub Actions](docs/github-actions.md)
- [CurseForge](docs/curseforge.md)
- [Agents and handoff](docs/agent-roles.md)
- [Obsidian vault](docs/obsidian.md)
- [Model routing](docs/model-routing.md)
- [ADRs](docs/adr/)

## Known limitations

- `addon-auditor` is optional. Without it the pipeline uses a built-in fallback audit and records that fact in `test.json`.
- Live GitHub/CurseForge publishing requires your own tokens and a real project id; dry-run is the tested path in a fresh clone.
- `waf skills install` writes to `$DSH_HOME/skills`; under a workspace-only sandbox it needs explicit permission, and `waf skills check` then reports drift until the install runs.
- `evals/evals.json` documents expected routing and first tool calls. `waf eval` scores recorded answers deterministically; no answers are recorded in this repository, so a green `waf eval check` proves the fixtures are valid, not that a model passed them.
- CurseForge without an API key returns zero research candidates and records `blocked`, rather than silently returning an empty list.
- Some hosting/sandbox environments forbid child processes. GitHub publishing therefore uses the HTTPS Git Data API; local `git` is only needed for changelogs and tags, and degrades safely.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) first. Please do not commit generated addons, run state, vault contents or credentials.

## License

MIT. See [LICENSE](LICENSE). The template and skills may be used in your own addons; keep attribution when forking someone else's addon.
