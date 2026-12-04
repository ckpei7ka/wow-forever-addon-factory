# MCP-сервер

`mcp-server/server.mjs` — stdio MCP-сервер, который даёт агентам те же стадии, что и `waf`. Он не дублирует логику: инструменты вызывают `pipeline/stages.mjs` и `core/*`.

## Запуск

```bash
node mcp-server/server.mjs
```

Сервер пишет в stderr: `wow-addon-factory MCP server ready (23 tools)`. В stdout — только MCP-протокол.

## Регистрация в DSH

Добавьте запись в `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (по умолчанию `$DSH_HOME` — это `~/.dsh`; имя профиля обычно `desktop`). Путь к репозиторию и логин подставьте свои:

```yaml
- insert:
    - id: mcp-wow-addon-factory
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        transport: stdio
        serverName: wow_addon_factory
        command: node
        args:
          - mcp-server/server.mjs
        cwd: /path/to/wow-addon-factory
        env:
          GITHUB_OWNER: your-github-login
        toolCallTimeoutMs: 180000
        failOnStartupError: false
```

Инструменты видны как `mcp__wow_addon_factory__<name>` **в новой сессии**. В текущей сессии набор инструментов не меняется. Если сервер не поднялся — смотреть консоль приложения (файлового лога нет); `failOnStartupError: false` не роняет DSH.

Для другой машины/профиля: заменить пути и `serverName`, не дублировать имя (дубликат `serverName` ломает второй инстанс).

## Инструменты

| Инструмент | Аргументы | Что делает |
|---|---|---|
| `wow_forever_platform` | — | константы Forever, правила, install path |
| `waf_init_run` | `slug`, `name`, `description`, `mustHave[]`, `niceToHave[]`, `addonName?`, `version?`, `curseProjectId?`, `repo?` | создать прогон, закрыть intake |
| `waf_list_runs` | — | список прогонов |
| `waf_run_status` | `id` | статус, гейты, события |
| `waf_next_step` | `id` | следующая стадия и команда |
| `waf_check_duplicate` | `name`, `description?`, `mustHave[]?`, `query?`, `maxPages?` | preflight-проверка дубля без создания прогона: duplicateRisk, ближайшие аддоны, рекомендация |
| `waf_research` | `id`, `query?`, `allowEmpty?`, `allowPartial?` | ресёрч существующих аддонов (короткие запросы, каталоги с фильтром); при неполном покрытии — `blocked`, `allowPartial` принимает неполную проверку |
| `waf_analyze` | `id`, `forceBuild?`, `reason?` | решение adopt/extend/fork/build; при существующем аддоне — `blocked`, для build нужен `reason` |
| `waf_develop` | `id`, `source?`, `force?`, `gitInit?`, `author?` | скаффолд/копия + валидация |
| `waf_validate` | `dir` | TOC + Lua + XML без прогона |
| `waf_audit` | `dir` | addon-auditor или fallback |
| `waf_test` | `id`, `strict?` | аудит + zip + проверки |
| `waf_package` | `dir`, `outDir?`, `version?` | собрать zip |
| `waf_bump_version` | `dir`, `bump?`, `set?`, `notes?` | semver + TOC + changelog |
| `waf_version_stage` | `id`, `bump?`, `set?`, `tag?`, `notes?` | стадия версии |
| `waf_publish_github` | `dir`, `owner`, `name`, `description?`, `private?`, `dryRun?` | создать repo и push |
| `waf_publish_curseforge` | `projectId`, `zipPath`, `changelog?`, `displayName?`, `releaseType?`, `dryRun?`, `confirmLive?` | upload в CF |
| `waf_deploy_stage` | `id`, `owner?`, `repo?`, `curseId?`, `tag?`, `live?`, `confirmLive?`, `firstUploadManual?`, `manualUploadConfirmed?` | стадия деплоя |
| `waf_verify` | `id` | проверка релиза |
| `waf_document` | `id`, `vault?` | стадия документации: обновить Obsidian-vault |
| `waf_search_docs` | `query`, `limit?`, `vault?` | поиск по ошибкам/диагностике до повторной проверки |
| `waf_run_stage` | `id`, `stage`, `flags?` | generic-запуск стадии (research…document) |
| `waf_agent_route` | `role?`, `escalate?` | модель роли: provider/model/reasoning_effort или вся матрица |

## Безопасность

- **Dry-run по умолчанию.** `waf_publish_github` и `waf_publish_curseforge` требуют `dryRun: false`; стадии — `live: true` **и** `confirmLive: true`.
- **Токены только из env.** MCP-схемы не принимают токены в аргументах. `GITHUB_TOKEN`, `CF_API_TOKEN`, `WAGO_API_TOKEN` читаются из окружения процесса.
- **First upload manual.** `waf_deploy_stage` с `firstUploadManual: true` вернёт инструкцию, а не загрузит файл; после ручной загрузки — `manualUploadConfirmed: true`.
- **Redaction.** `util.redact` вычищает токены из сообщений об ошибках; не логируйте env целиком.
- **Никакого arbitrary code.** MCP-сервер не исполняет присланный код; только известные стадии.

## Примеры

### Ресёрч и решение

```json
{"id": "20261125-forever-timer", "query": "cooldown timer", "allowEmpty": false}
```

Ответ — JSON с `queries`, `candidates`, `duplicateRisk`, `stopRecommended`, `closest`, `coverage`, `notes`. Если CurseForge без ключа: `sources[0].blocked = "CURSEFORGE_API_KEY is not set"`, `coverage: partial`. Стадия в этом случае останавливает пайплайн (`blocked`, гейт `coverage_complete`): неполная проверка не доказывает уникальность. Осознанно продолжить можно с `allowPartial: true`.

Перед созданием прогона вызовите `waf_check_duplicate`; при `duplicateRisk: high` не запускайте `waf_init_run`, а при `coverage: partial` не считайте пустую выдачу доказательством уникальности. Отклонённый `GITHUB_TOKEN` не блокирует поиск: GitHub повторяется анонимно.

### Деплой dry-run

```json
{"id": "20261125-forever-hello", "owner": "demo-owner", "curseId": "123456"}
```

Ответ содержит `github.dryRun: true`, `curseforge.ready`, `blockers`.

### Live GitHub (после проверки)

```json
{"id": "20261125-forever-hello", "owner": "your-github-login", "live": true, "confirmLive": true}
```

Требует `GITHUB_TOKEN` с правами `repo`. Создаст/обновит репозиторий, поставит тег, сделает release.

## Смоук-тест

```bash
node mcp-server/server.mjs < test/mcp-smoke.jsonl
```

Ожидаемо: `initialize`, `tools/list` (23 инструмента), `wow_forever_platform` с `interface: 16001`.

## Ограничения

- Один инстанс = один stdio-процесс; параллельные вызовы сериализуются MCP-клиентом.
- Долгие стадии (ресёрч) могут упереться в `toolCallTimeoutMs` (180 с в профиле).
- В песочнице DSH внешние процессы запрещены, поэтому `addon-auditor` и локальный git недоступны; сервер использует fallback.
