# Итог улучшений — 2026-12-04

Дополнение к [диагностике](2026-12-04-diagnostic-and-roadmap.md): что реально изменено, чем это проверено и что честно осталось за рамками. Никаких «зелёных» утверждений без команды, которой это проверяется.

## Что закрыто

| Проблема из диагностики | Статус | Доказательство |
|---|---|---|
| P0-1: CI ждал 22 инструмента при фактических 23 | закрыто | smoke сравнивает `tools/list` с экспортом `TOOLS`, хардкод числа удалён; локально `24 tools` |
| P0-2: 31 незакоммиченный файл, нет тега | закрыто | 3 коммита (`7b3628b`, `aad14c8`, `02797c6`) + аннотированный `v0.1.0`; изменения 0.2.0 — отдельный коммит и тег `v0.2.0` |
| P0-3: скиллы дрейфуют, `wow-forever-docs` не установлен | закрыто в репозитории и на этой машине | `waf skills check` → OK, 7 совпадений; дрейф лечится `waf skills install --force` (в песочнице — с доступом вне workspace) |
| P0-4: дубли токенов в `.secrets` и `.env` | закрыто | `.secrets` (корень `ai-skills`) удалён после сверки значений с `.env` (значения не печатались); `.env` остаётся единственным местом и в `.gitignore` |
| P0-5: файл `CON` с приглашением git-credential в корне | закрыто | удалён |
| P0-6: `waf doctor` считал `spawn EPERM` поломкой | закрыто | статус `skip` с объяснением sandbox; `warn` только для реально отсутствующего инструмента; `doctor --json` |
| P1: skills CLI-first, без валидации и установки | закрыто | тела переписаны MCP-first; `core/skills.mjs` (validate/check/install/manifest); `waf skills list\|check\|install` |
| P1: MCP без annotations/structured-проверок/валидации аргументов | закрыто | `title` + 4 annotations у всех 24 инструментов, `assertArguments` до старта стадии, `instructions`, версия из `package.json` |
| P1: документация MCP расходится с кодом | закрыто | `docs/mcp-tools.md` и `docs/mcp-contract.json` генерируются `waf docs sync`; `waf docs check` в тестах и CI |
| P1: контрактные тесты отсутствуют | закрыто частично | 45 тестов: registry/annotations/closed schema, валидация, path guard, skills drift/install, docs snapshot; нет теста самого stdio-транспорта (кроме smoke) |
| P1: произвольные пути в write-инструментах | закрыто | `core/safety.mjs`, ограничение фабрикой/cwd/`WAF_ALLOWED_ROOTS`; тест на отказ |
| P1: CI только ubuntu | закрыто частично | matrix ubuntu+windows, node 20/22; полный прогон на GitHub Actions не выполнялся (нет push в этой сессии) |

## Проверки, которые действительно запускались

```bash
npm test                                   # 45/45 pass, ~0.7 s
node mcp-server/server.mjs < test/mcp-smoke.jsonl   # exit 0, "ready (24 tools)"
node pipeline/cli.mjs docs check           # OK, 16 файлов
node pipeline/cli.mjs skills check         # OK, matching 7, manifest v0.2.0
node pipeline/cli.mjs doctor               # есть skip для spawn-запрещённых probes
```

## Что осталось (следующие шаги, без имитации готовности)

1. **P2 — MCP resources/prompts и прогресс.** Инструменты — это только один примитив MCP. Ресурсы (например, `waf://runs/<id>`, `waf://contract`) и prompt-шаблоны (research/analysis/test review) сделают сервер полноценным, а не «24 функции».
2. **P2 — публикация сервера.** Сейчас `private: true` и подключение по абсолютному пути. Нужны `server.json` (MCP registry), npm publish или DSH-bundle, версия в `ServerInfo` уже из `package.json`.
3. **P2 — агентные роли.** `agents/*.md` и `core/agent-models.mjs` не исполняются: нет DSH presets, `spawnArgs` нигде не вызывается. Либо подключить роли к DSH presets, либо честно пометить routing как «advisory» в `docs/agent-roles.md`.
4. **P2 — evals.** `evals/evals.json` фиксируют ожидаемый первый инструмент и обязательные шаги, но автоматического скоринга нет. Нужен прогон через MCP-клиент и проверка `first_tool`/`must_mention`.
5. **P2 — конкурентность.** `saveRun`/`finishStage` остаются read-modify-write без блокировки; два MCP-вызова одного run.json могут перезаписать друг друга. Нужен file lock.
6. **P2 — воспроизводимость zip.** `core/package.mjs` пишет zip без фиксированного mtime; SHA256 нестабилен между сборками.
7. **P2 — разбиение `core/knowledge.mjs`** (1844 строки): каталог ошибок, рендеринг заметок и vault-граф в одном модуле.
8. **P2 — покрытие.** Нет coverage-гейта; stages/CLI/MCP-dispatch проверяются косвенно через тесты и smoke.

## Честные ограничения этой итерации

- Установка скиллов в `~/.dsh/skills` требует записи вне workspace: в песочнице `workspace-write` команда падает `EPERM`, поэтому она выполнялась с разовым `danger-full-access` и обоснованием. Без этого разрешения `waf skills check` будет показывать drift — это ожидаемое состояние, а не баг.
- Полная матрица CI (windows/ubuntu × node 20/22) не проверена на GitHub — workflow обновлён, но прогона не было.
- `waf doctor` различает sandbox-отказ и отсутствие инструмента, но не проверяет `CURSEFORGE_API_KEY` в research-сценарии; отсутствие ключа по-прежнему блокирует research при `coverage: partial` (by design).
- Отчёт [2026-12-04-diagnostic-and-roadmap.md](2026-12-04-diagnostic-and-roadmap.md) сохранён как историческое состояние «до», его числа (23 инструмента, 5,1/10) не переписываются.
