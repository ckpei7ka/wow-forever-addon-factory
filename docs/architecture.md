# Архитектура

## Цель

Сделать разработку аддонов для WoW Forever повторяемой: один и тот же пайплайн для человека, CLI и агентов, с исполняемыми гейтами и артефактами, которые можно проверить постфактум.

Архитектура сознательно разделена на **детерминированное ядро** и **агентные инструкции**. Всё, что можно проверить кодом (TOC, Lua, zip, semver, API), проверяется кодом; модели остаётся ресёрч, анализ смысла и написание кода.

## Слои

```mermaid
flowchart TB
  subgraph Clients
    H[Человек / терминал]
    A[Агент: orchestrator]
    M[MCP-клиент]
  end

  subgraph Interfaces
    CLI[pipeline/cli.mjs<br/>waf]
    MCP[mcp-server/server.mjs<br/>24 tools]
  end

  subgraph Orchestration
    ST[pipeline/stages.mjs<br/>стадии + гейты]
    RUN[core/run.mjs<br/>run.json, артефакты]
  end

  subgraph Core
    TOC[core/toc.mjs]
    LUA[core/lua.mjs]
    PKG[core/package.mjs]
    VER[core/version.mjs]
    RES[core/research.mjs]
    ANA[core/analyze.mjs]
    AUD[core/audit.mjs]
    GH[core/github.mjs]
    CF[core/curseforge.mjs]
    SCF[core/scaffold.mjs]
    FW[core/forever.mjs]
    KNW[core/knowledge.mjs<br/>Obsidian-vault]
  end

  subgraph External
    GHAPI[GitHub API]
    CFAPI[CurseForge API]
    WEB[CurseForge / GitHub / каталоги]
    AUDITOR[addon-auditor, опционально]
  end

  H --> CLI
  A --> CLI
  M --> MCP
  CLI --> ST
  MCP --> ST
  ST --> RUN
  ST --> TOC & LUA & PKG & VER & RES & ANA & AUD & GH & CF & SCF
  ST --> KNW
  TOC & PKG & SCF --> FW
  RES --> WEB
  AUD --> AUDITOR
  GH --> GHAPI
  CF --> CFAPI
```

### `core/` — единственный источник правды

| Модуль | Отвечает за | Ключевые экспорты |
|---|---|---|
| `forever.mjs` | константы платформы и правила | `FOREVER`, `FOREVER_RULES`, `foreverSupportFromText` |
| `toc.mjs` | парсинг/валидация TOC, профиль игры | `parseTocText`, `parseAddonDir`, `detectProfile` |
| `lua.mjs` | Lua 5.1, запрещённые API, XML | `lintLuaFile`, `lintLuaDir`, `validateXmlDir` |
| `package.mjs` | zip по правилам `.pkgmeta` | `packageAddon`, `collectPackageFiles` |
| `version.mjs` | semver, `## Version`, changelog | `bumpSemver`, `setVersionInTocs`, `prependChangelog` |
| `research.mjs` | поиск существующих аддонов | `researchExistingAddons`, `mergeCandidates` |
| `analyze.mjs` | покрытие требований и решение | `decide`, `analyzeCandidate` |
| `audit.mjs` | внешний аудит или fallback | `auditAddon`, `findAuditor` |
| `github.mjs` | репозиторий, push, тег, release | `publishRepo`, `pushViaApi`, `createRelease` |
| `curseforge.mjs` | игра 88568, upload | `resolveForeverGameVersion`, `uploadFile` |
| `scaffold.mjs` | шаблон → аддон | `scaffoldAddon` |
| `knowledge.mjs` | генерация Obsidian-vault и поиск по ошибкам | `writeDocumentation`, `searchKnowledge`, `collectFailures`, `ERROR_CATALOG` |
| `run.mjs` | состояние прогона и гейты | `newRun`, `startStage`, `finishStage`, `gate` |
| `mcp-validation.mjs` | проверка аргументов по inputSchema | `validateArguments`, `assertArguments` |
| `safety.mjs` | границы записи для CLI/MCP | `allowedRoots`, `isInside`, `assertWritablePath` |
| `skills.mjs` | исходники, установка и дрейф скиллов | `validateSkills`, `checkSkills`, `installSkills` |
| `util.mjs` | fetch, fs, process, redaction | `fetchJson`, `run`, `walk`, `redact` |

`forever.mjs` импортируется всеми, кто проверяет совместимость. Ни один промпт или skill не должен хардкодить `16001`: только `FOREVER.interface` или явная константа в одном месте.

### CLI и MCP — два транспорта к одному ядру

CLI и MCP вызывают **одни и те же** функции `pipeline/stages.mjs`, а не дублируют логику. Разница только в формате ввода/вывода и в подтверждении live-операций:

- CLI: `--live`, `--manual-upload-confirmed`, интерактивный терминал.
- MCP: `confirmLive: true` в аргументах инструмента, JSON-ответ, `isError` при провале гейтов.

MCP — не «тонкая обёртка без правил»: каждый инструмент имеет `title` и `annotations` (`readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`), аргументы проверяются по `inputSchema` до запуска стадии (`core/mcp-validation.mjs`), а запись ограничена `core/safety.mjs`. Эти же схемы — источник для `docs/mcp-tools.md` и `docs/mcp-contract.json` (генерация `pipeline/docs.mjs`, команда `waf docs sync`). `waf_skills_check` сравнивает установленные скиллы с репозиторием через `core/skills.mjs`.

## Поток данных прогона

```mermaid
sequenceDiagram
  participant U as Пользователь/агент
  participant C as waf CLI
  participant S as stages.mjs
  participant R as run.json
  participant X as Внешние API
  participant D as runs/<id>/

  U->>C: init --name --description --must-have
  C->>R: создать run, intake gates
  U->>C: research
  C->>S: stageResearch
  S->>X: CurseForge / GitHub / каталоги
  S->>D: research.json
  S->>R: gates + status
  U->>C: analysis
  S->>D: analysis.json (decision, rationale, risks)
  U->>C: develop
  S->>D: addons/<Name>/ + develop.json
  U->>C: test
  S->>D: test.json + dist/<Name>-<ver>.zip
  U->>C: version
  S->>D: version.json + CHANGELOG + TOC
  U->>C: deploy
  S->>X: GitHub API / CurseForge API
  S->>D: deploy.json
  U->>C: verify
  S->>D: verify.json
  U->>C: document
  S->>D: document.json + vault/ (ошибки, диагностика, релизы)
```

Важно: **каждая стадия идемпотентна настолько, насколько это возможно**. Повторный `research` перезаписывает `research.json`, повторный `test` пересобирает zip. `version` не откатывает версию назад без `--allow-downgrade`; `deploy` в dry-run ничего не меняет.

## Состояние прогона

`runs/<YYYYMMDD>-<slug>/run.json`:

```json
{
  "id": "20261125-forever-hello",
  "name": "Forever Hello",
  "status": "done",
  "spec": { "description": "...", "mustHave": ["..."] },
  "addon": {
    "name": "ForeverHello",
    "title": "Forever Hello",
    "version": "0.2.0",
    "dir": "addons/ForeverHello",
    "repo": "demo-owner/ForeverHello",
    "curseProjectId": "123456"
  },
  "decision": { "value": "build", "primary": null, "rationale": ["..."] },
  "stages": {
    "intake":   { "status": "passed", "gates": [...], "attempts": 1 },
    "research": { "status": "passed", "artifact": "research.json", "gates": [...] }
  },
  "events": [{ "at": "...", "type": "decision", "value": "build" }]
}
```

Инварианты:

1. `run.json` — единственный источник статуса; артефакты — детали стадии.
2. `finishStage` перечитывает `run.json` с диска, поэтому вызывающий код обязан сохранить изменения **до** завершения стадии (иначе перезапишет).
3. Гейт = `{ stage, id, ok, detail, at }`; упавший гейт не удаляется, а фиксируется.
4. `status` прогона: `active` → `done` при всех стадиях `passed`; `failed`/`blocked` не маскируются.

## Границы ответственности

| Решение | Кто принимает | Где фиксируется |
|---|---|---|
| Нужен ли новый аддон | research + analysis + человек | `analysis.json`, `run.decision` |
| Архитектура аддона | developer (агент) | `addons/<Name>/`, README |
| Проходит ли тест | tester + гейты | `test.json` |
| Можно ли деплоить | человек (`--live` / `confirmLive`) | `deploy.json` |
| Первая загрузка CurseForge | человек вручную | `deploy.json.manualUploadRequired` |

## Почему так

- **JSON, а не БД.** Прогон можно прочитать, продиффить и закоммитить; нет сервера и миграций.
- **CLI + MCP, а не только MCP.** CI и человек могут запускать пайплайн без LLM; MCP — тонкая обёртка.
- **Pure HTTPS GitHub.** В песочнице DSH `spawn` запрещён; Git Data API работает без локального git и не требует credential helper.
- **Fallback-аудит.** Внешний `addon-auditor` полезен, но не должен быть единственной точкой отказа; встроенные проверки всегда доступны.
- **Dry-run по умолчанию.** Ошибка в аргументах не должна создавать репозиторий или загружать файл.

Подробнее решения: [docs/adr/](adr/).
