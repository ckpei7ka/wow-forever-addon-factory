# Подключение MCP-сервера к DSH

Сервер `mcp-server/server.mjs` — обычный stdio MCP-сервер (JSON-RPC 2.0, MCP `2024-11-05`). DSH запускает его как отдельный процесс, поэтому в песочнице не нужны `spawn`/сеть на стороне агента.

## 1. Проверить сервер без DSH

```bash
node mcp-server/server.mjs < test/mcp-smoke.jsonl
```

В stderr должно быть `wow-addon-factory MCP server ready (24 tools)`, в stdout — три JSON-ответа: `initialize`, `tools/list` (24 инструмента) и `tools/call` для `wow_forever_platform`.

## 2. Зарегистрировать в профиле DSH

Файл: `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (обычно `C:\Users\<user>\.dsh\profiles\desktop\cordis.patch.yml`).

```yaml
- insert:
    - id: mcp-wow-addon-factory
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        transport: stdio
        serverName: wow_addon_factory
        command: node
        args: ["F:\\WorkSpace\\ai-skills\\wow-addon-factory\\mcp-server\\server.mjs"]
        cwd: F:\WorkSpace\ai-skills\wow-addon-factory
        env:
          GITHUB_OWNER: your-github-login
        toolCallTimeoutMs: 180000
        failOnStartupError: false
```

- `name` — npm-пакет MCP-клиента DSH (`@deepseek-ai/dsh-mcp-client`), не имя сервера.
- `serverName: wow_addon_factory` — под этим именем инструменты попадают в сессию: `mcp__wow_addon_factory__<tool>`.
- `command`/`args` должны указывать на `node` и абсолютный путь к `server.mjs`. Относительные пути зависят от процесса DSH и не рекомендуются.
- `GITHUB_TOKEN` и `CF_API_TOKEN` держите в `wow-addon-factory/.env` (он в `.gitignore`) или в env профиля; в `cordis.patch.yml` секретов быть не должно.
- `failOnStartupError: false` не валит DSH, если сервер не поднялся; инструменты просто не появятся. Ошибку смотрите в логе DSH.

## 3. Применить и проверить

Профиль применяется после перезапуска DSH. В новой сессии:

1. `mcp__wow_addon_factory__wow_forever_platform` — должен вернуть `platform.interface: 16001` и 9 стадий.
2. `mcp__wow_addon_factory__waf_skills_check` — сравнит установленные в `$DSH_HOME/skills` скиллы с репозиторием; `drifted`/`missing` означает, что нужно выполнить `waf skills install --force` (в песочнице — с разрешением на запись вне workspace).
3. `mcp__wow_addon_factory__waf_list_runs` — покажет прогоны; `waf_run_status` — состояние и гейты.

## Что сервер гарантирует

- Аргументы проверяются по `inputSchema` до запуска стадии: неизвестный ключ, отсутствующее обязательное поле, неверный тип или enum дают `Invalid arguments for <tool>: ...`.
- Кроме инструментов сервер отдаёт ресурсы (`waf://contract`, `waf://runs`, `waf://runs/{id}`) и prompt-шаблоны ревью (`research-review`, `analysis-review`, `test-review`, `release-checklist`); они описаны в `docs/mcp-tools.md`.
- `waf_agent_route` возвращает `advisory: true`: сервер не запускает агентов, а только разрешает маршрут для DSH/AgentTeams (см. `docs/agent-roles.md`).
- Записывающие инструменты (`waf_init_run`, `waf_develop`, `waf_package`, `waf_bump_version`, `waf_document`, `waf_run_stage`) принимают пути только внутри фабрики, текущего каталога или каталогов из `WAF_ALLOWED_ROOTS`. Чтение не ограничено.
- `waf_publish_curseforge`/`waf_deploy_stage` в live-режиме требуют `confirmLive: true`; `waf_publish_github` по умолчанию dry-run.
- Инструменты с `destructiveHint: false` и `readOnlyHint: true` (см. `docs/mcp-contract.json`) можно вызывать без риска изменить репозиторий.

## Диагностика

| Симптом | Причина | Что делать |
|---|---|---|
| Инструментов нет в сессии | сервер не стартовал или профиль не применён | перезапустить DSH; запустить пункт 1 вручную |
| `Invalid arguments for ...` | ошибка в схеме вызова | свериться с `docs/mcp-tools.md`/`mcp-contract.json` |
| `escapes the allowed roots` | путь вне фабрики | выполнить внутри репозитория или задать `WAF_ALLOWED_ROOTS` |
| `waf_skills_check` показывает drift | установленные скиллы устарели | `waf skills install --force` |
| `research` блокируется на coverage | нет `CURSEFORGE_API_KEY` | добавить ключ или осознанно `allowPartial` |
| `waf deploy --live` отказывает | нет подтверждения | `confirmLive: true` только после явного согласия человека |

Сгенерированные `docs/mcp-tools.md` и `docs/mcp-contract.json` обновляются командой `waf docs sync`; `waf docs check` проверяет, что они соответствуют коду.
