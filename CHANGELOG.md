# Changelog

## 0.3.0 — 2026-12-04

### MCP server

- Resources: `waf://contract` (platform, rules, stages, tool surface), `waf://runs` and the template `waf://runs/{id}`. Unknown URIs are rejected with `InvalidParams`, not answered with an empty payload.
- Prompts: `research-review`, `analysis-review`, `test-review`, `release-checklist`. Each carries the gate text and, when a `runId` argument is passed, the live `run.json` summary; missing required arguments fail loudly.
- `waf_agent_route` now returns `advisory: true` and an explicit note: the server never spawns agents, it only resolves a route for DSH or AgentTeams.
- `docs/mcp-tools.md`, `docs/mcp-contract.json` and every skill's `references/tools.md` now also document resources, resource templates and prompts; `waf docs check` covers them.
- `test/mcp-protocol.test.mjs` drives the server through an in-memory MCP client (list/read resources, list/get prompts, error paths), so resources and prompts are tested over the protocol, not by importing handler functions.

### Reliability

- `core/lock.mjs`: `run.json` writes are serialized by an exclusive lock file with stale-lock reclaim and a timeout that names the holder; `core/util.mjs` writes through a temp file + rename. Concurrent `startStage`/`finishStage` calls no longer overwrite each other.
- `core/package.mjs`: entries are sorted and carry a fixed 1980-01-01 DOS timestamp, so rebuilding the same tree yields the same SHA256; `npm test` asserts byte equality of two builds.

### Evals

- `core/evals.mjs` and `waf eval`: `--list`, `check` (schema validation) and `<skill> --responses <file>` scoring of recorded answers against `first_tool` / `must_mention` / `must_not`. No model is called; a missing answer fails the case.
- All seven `evals/evals.json` suites validate, and a test proves every suite names a registered tool.

### Documentation

- New [docs/mcp-publishing.md](docs/mcp-publishing.md): what is already pushed, what blocks npm publishing (`private: true`, no npm auth, no `server.json`), the npm/registry path, the git-install path, the sandbox TLS workaround for `git push`, and the objective `npm view` check. Distribution: `main` (`64b011e`) and the annotated tags `v0.1.0`–`v0.3.0` were pushed to `ckpei7ka/wow-forever-addon-factory` on 2026-12-04 and verified through the API; the npm name was still free (`E404`) and nothing was published there.
- [docs/agent-roles.md](docs/agent-roles.md) and [docs/model-routing.md](docs/model-routing.md) now state that routing is advisory and describe who actually spawns a role.
- README documents the reliability guarantees, resources/prompts and `waf eval`, and drops the stale "no scoring harness" limitation.

### Tests

- `npm test` is now 65 tests: lock contention, reproducible packaging, MCP protocol, eval scoring and fixture validation.

## 0.2.0 — 2026-12-04

### MCP server

- The server now exports an `instructions` text: research-first, gates are the source of truth, live deploy only after explicit confirmation, check installed skills before following one.
- Every tool has a human `title` and MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`); the server refuses to start when a tool is missing its annotations.
- New read-only tool `waf_skills_check` compares the installed DSH skills with `skills/` and reports missing or drifted copies.
- Arguments are validated against the tool input schema before dispatch: missing required values, unknown keys, wrong types and invalid enums are rejected with `Invalid arguments for <tool>: ...` instead of failing deep inside a stage.
- Write tools are constrained to the factory, the current directory and `WAF_ALLOWED_ROOTS`; paths outside are rejected before anything is modified.
- The advertised server version now comes from `package.json`.

### Skills

- All seven skills are MCP-first: they name the `waf_*` tool and its arguments, the exact gates that must pass, and the fallbacks, with the CLI as a secondary path.
- Each skill ships `references/platform.md`, `references/tools.md` (generated from `core/forever.mjs` and the MCP tool schemas) and `evals/evals.json` with expected first tool, required mentions and forbidden shortcuts.
- `waf skills check` detects installed-copy drift by content hash; `waf skills install --force` installs or repairs the DSH skill copies and writes a manifest.

### Documentation

- `docs/mcp-tools.md` and `docs/mcp-contract.json` are generated from the server (`waf docs sync`); `waf docs check` fails on drift.
- `docs/mcp-setup.md` documents connecting the server to DSH (including `serverName` vs `name`).
- README files, `docs/architecture.md`, `AGENTS.md` and translations describe 24 tools.

### Pipeline and CLI

- `waf doctor` distinguishes sandbox denials (`skip`) from missing tools (`warn`) and reports drift between the repository skills and the installed copies.
- New commands: `waf skills list|check|install`, `waf docs sync|check`.
- `npm test` includes validation, safety, skills drift/install and docs-snapshot tests (45 tests).

### CI

- Matrix runs on Ubuntu and Windows with Node 20 and 22.
- Syntax check for every tracked `.mjs`, document generation check, skill source validation, and a smoke test that compares `tools/list` with the exported tools instead of a hard-coded count.

### Fixed

- CI asserted 22 tools while the server already exposed 23 (and README claimed 23 tests); the smoke test now derives the count.
- 31 uncommitted files from the previous work-in-progress were reviewed, split into three commits and tagged `v0.1.0` before this release.
