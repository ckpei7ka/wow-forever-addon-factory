# Changelog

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
