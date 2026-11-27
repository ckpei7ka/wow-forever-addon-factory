# Contributing to wow-addon-factory

Thanks for helping build the WoW Forever addon toolchain. This repository is the **factory** — the pipeline, template, MCP server, agent skills and documentation. Addons generated with it live in their own repositories.

## Before you start

- Read [README.md](README.md), [AGENTS.md](AGENTS.md) and [docs/architecture.md](docs/architecture.md).
- Node.js 20+ is required. `npm install`, then `npm test` must pass before and after your change.
- For engine changes, keep the deterministic core in `core/` separate from agent instructions in `agents/`, `skills/` and `docs/`. Gates must be executable checks, not prose.

## What to contribute

Good first contributions:

- Fix a gate or a Lua 5.1 / TOC compatibility bug in `core/` (add a test).
- Improve a stage's dry-run behaviour or error message.
- Add a platform detail verified against WoW Forever (`1.60.1`, Interface `16001`).
- Improve the MCP tool schemas or the smoke test without changing semantics.
- Translate or correct the READMEs.
- Add an example addon under `examples/`.

Please do **not** commit:

- generated addons (`addons/`), run state (`runs/`), the Obsidian vault (`vault/`) or `.tmp/`;
- credentials, `.env`, tokens, private paths or personal machine details;
- large binaries or zip artifacts (`dist/`, `*.zip` are ignored).

## Development workflow

```bash
git clone https://github.com/<your-login>/wow-forever-addon-factory.git
cd wow-forever-addon-factory
npm ci
npm test
```

Create a topic branch, make a focused change, add or update tests, and run:

```bash
npm test
node pipeline/cli.mjs doctor
node pipeline/cli.mjs mcp --dry-run   # if you touched the MCP server
```

There is no build step: the project is plain ESM and runs directly on Node.

## Tests

`test/run.mjs` runs `test/core.test.mjs` and `test/agent-models.test.mjs` in one process (the DSH sandbox forbids child processes). Tests use temporary directories and the `examples/ForeverHello` fixture, and must not require network access, GitHub, CurseForge or a local WoW installation.

For a core change:

1. Add a failing test that describes the bug or the new gate.
2. Fix the implementation.
3. Run the whole suite, not only the new test.

## Gates and stage changes

Stages live in `pipeline/stages.mjs`, gates in `core/`. A gate must return `pass`/`fail` with a concrete reason and write its result into `run.json`. Do not silently skip a gate; if a gate is wrong, fix the gate and its test rather than bypassing it.

Live operations (`--live`, `dryRun: false`, `confirmLive: true`) stay opt-in, and the first CurseForge upload remains manual by platform policy.

## Agent-facing docs

When a workflow changes, update all of:

- `AGENTS.md` (hard rules and command list);
- the relevant `skills/<name>/SKILL.md`;
- the matching `agents/<role>.md`;
- `docs/pipeline.md` and, if relevant, `docs/mcp-tools.md` and `docs/obsidian.md`.

Keep instructions concise and point to files instead of duplicating them. The source of truth for a command is the CLI; the source of truth for platform constants is `core/forever.mjs`.

## Style

- ES modules, Node 20+, no transpiler, no build output.
- Match the existing formatting (2-space indent, double quotes, semicolons).
- User-facing CLI text is concise English; agent instructions are in Russian today, code and identifiers in English.
- Prefer small, reviewable commits with a clear message.

## Pull requests

Describe the problem, the change, and how you verified it. Link an issue when one exists. CI runs `npm test` on Node 20 and 22. A PR is ready when tests pass and no generated or private files are included.

## License

By contributing you agree that your contribution is licensed under the MIT License (see [LICENSE](LICENSE)). For forked addons, keep the original license and attribution.
