# Агенты и handoff

## Роли

| Роль | Файл | Модель | Отвечает за | Не делает |
|---|---|---|---|---|
| Orchestrator | `agents/orchestrator.md` | `deepseek-flash` (cloud) | ведёт прогон, выбирает следующую стадию, следит за гейтами | не пишет код аддона, не аппрувит сам себя |
| Researcher | `agents/researcher.md` | `waf-gpt-oss-20b` | поиск существующих аддонов, Forever-совместимость, источники | не принимает решение «писать/не писать» |
| Analyst | `agents/analyst.md` | `deepseek-flash` (cloud) | покрытие требований, риски, решение adopt/extend/fork/build | не пишет код |
| Developer | `agents/developer.md` | `waf-qwen2.5-coder-14b` | архитектура и код аддона, TOC, SavedVariables, UI | не подписывает релиз |
| Tester | `agents/tester.md` | `waf-qwen3-8b` | независимая проверка: аудит, zip, edge cases, чек-лист | не правит код, только findings |
| Release manager | `agents/release-manager.md` | `waf-qwen3-14b` | semver, changelog, тег, GitHub release | не загружает первый файл в CF |
| Deployer | `agents/deployer.md` | `waf-qwen3-8b` | live-деплой, проверка результата | не запускает live без явного подтверждения |
| Documentarian | `agents/documentarian.md` | `waf-qwen3-14b` | Obsidian-vault как граф: ошибки по гейтам, диагностика, релизы и обратные ссылки; поиск перед повторной проверкой | не считает документацию заменой test/verify |

Маршруты, обоснование выбора, fallback-правила и настройка локальных моделей —
[`docs/model-routing.md`](model-routing.md). Реестр — `config/agent-models.json`,
проверка — `npm run agents -- matrix`.

## Исполнение: advisory, а не автоспавн

Фабрика **не запускает** агентов и не применяет маршруты из реестра сама. Роли
из таблицы выше — это контракт handoff, а исполнитель — сессия DSH или член
AgentTeams, которого запускает оркестратор. Что делает код фабрики:

- `npm run agents -- matrix|route|spawn-args` и MCP `waf_agent_route` читают
  реестр, валидируют его и возвращают `provider`/`model`/`reasoning_effort`;
  ответ MCP помечен `advisory: true` с пояснением;
- `spawnArgs` — готовый объект аргументов, но его передаёт вызывающая сторона
  (`subagent`, `add_member`), а не фабрика; наследование родительской модели
  считается ошибкой маршрутизации;
- разрешён ли маршрут в конкретной сессии, решает model-selection policy DSH,
  а не этот репозиторий.

Поэтому отсутствие DSH-пресетов у ролей — осознанное состояние, а не скрытый
рантайм: `docs/agent-roles.md` описывает роли и handoff, `docs/model-routing.md` —
маршруты и их проверку.

## Поток

```mermaid
flowchart LR
  O[orchestrator] --> R[researcher]
  R --> A[analyst]
  A -->|build/extend/fork| D[developer]
  A -->|adopt| V[verify existing]
  D --> T[tester]
  T -->|findings| D
  T -->|pass| RM[release-manager]
  RM --> DP[deployer]
  DP --> O
  DP --> DOC[documentarian]
  DOC --> O
```

Один прогон = один аддон. Оркестратор держит `run.json` и не даёт двум ролям одновременно менять один артефакт.

## Контракт handoff

Каждая передача — короткий JSON/структура, а не «продолжай»:

```json
{
  "run": "20261125-my-addon",
  "from": "analyst",
  "to": "developer",
  "stage": "analysis",
  "status": "passed",
  "decision": "build",
  "artifact": "runs/20261125-my-addon/analysis.json",
  "must_have": ["...", "..."],
  "constraints": ["Interface 16001", "Lua 5.1", "no loadstring", "secret values safe"],
  "open_questions": ["Нужен ли UI в стиле Blizzard Settings?"],
  "next_command": "waf develop 20261125-my-addon"
}
```

Правила:

1. **Артефакт важнее сообщения.** Если есть `analysis.json`, handoff ссылается на него, а не пересказывает.
2. **Гейты — источник истины.** «Я проверил» не заменяет `PASS` в `run.json`.
3. **Один owner на стадию.** Tester не правит код; developer не подписывает свой релиз.
4. **Решения фиксируются.** Любой override (`--build`, `--force`, live) попадает в `run.json`/`deploy.json` с причиной.
5. **Секреты не передаются.** Агенты не видят токены; live-операции выполняет человек или deployer с env.
6. **Опыт фиксируется.** Упавший гейт после исправления остаётся заметкой `ERR-*`; перед повторной диагностикой — `waf knowledge`.

## Стадии и роли

| Стадия | Owner | Проверяет |
|---|---|---|
| intake | orchestrator | полнота spec, must-have |
| research | researcher | источники, Forever evidence, duplicateRisk |
| analysis | analyst | решение + риски + rationale, `blocked` при существующем аддоне |
| develop | developer | TOC/Lua/XML гейты |
| test | tester | audit, zip, edge cases |
| version | release-manager | semver, changelog, tag |
| deploy | deployer | dry-run → live, CF manual |
| verify | deployer/orchestrator | zip, GitHub, CF |
| document | documentarian | ошибки по гейтам, диагностика, ссылки, отсутствие повторов |

## Правила качества

- **Research-first.** Нельзя переходить к develop, если research/analysis не passed. Исключение — явный `--force` с записью причины.
- **Дубликат — стоп, не FAIL.** `adopt`/`extend`/`fork` или `duplicateRisk: high` переводят прогон в `blocked`; develop не создаёт файлы. Orchestrator объясняет пользователю, что аддон уже есть, и предлагает adopt/extend/fork. `--build` разрешён только с `--reason`.
- **Не писать то, что есть.** Если `adopt` — код не пишется. Если `extend` — PR/модуль, не форк. Если `fork` — лицензия и атрибуция сохраняются.
- **Tester независим.** Он не «помогает» developer'у исправить, а возвращает findings с файлом/строкой/ожиданием.
- **Live только с человеком.** Deployer не вызывает `--live`/`confirmLive` без явного сообщения пользователя.
- **Никаких «примерно работает».** Гейт либо PASS, либо FAIL с причиной.

## Контекст и инструменты

- Оркестратор читает `run.json` и `waf next`, не перечитывает весь код.
- Researcher/analyst работают с `research.json`/`analysis.json`, а не с сырыми страницами.
- Developer читает шаблон и `docs/forever-platform.md`, а не весь репозиторий.
- Tester запускает `waf test`/`waf audit`, а не доверяет отчёту developer'а.
- Все агенты используют MCP `mcp__wow_addon_factory__*` или CLI; не дублируют проверки вручную.

## Stop conditions

Остановиться и спросить человека, если:

- research нашёл точный Forever-аддон с покрытием ≥ 0.9 или `duplicateRisk: high` — это `blocked`, а не повод писать код;
- исследование неполное (`coverage: partial`, нет `CURSEFORGE_API_KEY`), а пользователь просит гарантию уникальности;
- лицензия кандидата несовместима с форком;
- live-деплой требует токенов/прав, которых нет;
- CurseForge проект не создан или первый файл не прошёл модерацию;
- гейт падает по причине, которую нельзя исправить без изменения требований.
