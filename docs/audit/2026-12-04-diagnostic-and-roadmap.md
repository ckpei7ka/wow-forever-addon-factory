# Диагностика wow-addon-factory и план вывода на профессиональные рельсы

- Код проверен: `wow-addon-factory` @ `main`, коммит `a0090c2` (2026-11-27) + 31 незакоммиченный файл.
- Окружение: Windows, DSH, профиль `desktop`, MCP `wow_addon_factory` подключён.
- Область: репозиторий фабрики, скиллы `skills/`, MCP-сервер `mcp-server/`, роли `agents/`, процесс выпуска.
- Код не изменялся: это только диагностика и план.

## 1. Вердикт

Это сильный прототип с детерминированным ядром и редкой для таких проектов
документацией. До «профессиональных рельсов» не хватает пяти вещей:
зелёного CI, контрактов вместо ручных копий, единого источника правды,
исполняемых скиллов и ролей (а не только текстов) и упаковки MCP как продукта.

| Ось | Оценка | Комментарий |
| --- | --- | --- |
| Архитектура ядра | 8/10 | Стадии, гейты и run-модель продуманы; есть ADR и границы модулей |
| Детерминизм и гейты | 8/10 | Гейты персистятся, live-операции требуют явного подтверждения |
| Тесты | 5/10 | 32 теста проходят, но покрывают только `core/` и routing |
| CI | 3/10 | Красный из-за счётчика инструментов, нет lint/typecheck/pack |
| Скиллы | 4/10 | 7 штук вручную, 2 дрейфуют, 1 отсутствует, все CLI-first |
| MCP | 5/10 | 23 инструмента работают, но нет annotations, structured output, resources, prompts, валидации |
| Документация | 6/10 | Богатая, но расходится с кодом; README + 7 переводов без синхронизации |
| Release engineering | 3/10 | 0 тегов, 1 коммит, `private: true`, нет changelog и воспроизводимых артефактов |
| Безопасность | 4/10 | Токены в `.secrets` и `.env`, нет ограничения путей записи |
| Эксплуатация | 5/10 | `waf doctor` путает sandbox и отсутствие инструмента; нет CF search key |

**Итог: 5,1/10** — «хороший прототип», не «профессиональные рельсы».

## 2. Что проверено

```text
npm test                                  → 32/32 pass (node:test, ~0,7 c)
node mcp-server/server.mjs < test/mcp-smoke.jsonl → 23 tools, exit 0
git status --porcelain | wc -l            → 31
git tag | wc -l                           → 0
waf doctor                                → 7 WARN, из них 5 — spawn EPERM
сравнение skills/ и $HOME/.dsh/skills     → 6 установлено, 2 drift, 1 отсутствует
git grep "agents/" core pipeline mcp-server → пусто (роли не используются кодом)
```

Проверялись также `cordis.patch.yml` профиля, последний прогон
`runs/20261129-writ-crate-profit`, `vault/` (82 заметки), `.tmp/` (120 MB),
`.secrets/`, `.env` и CI-workflow.

## 3. Что уже работает и трогать не нужно

- **Девять стадий с персистентными гейтами.** `intake → research → analysis →
  develop → test → version → deploy → verify → document`; гейты и события
  пишутся в `runs/<id>/run.json`, стадия не продолжается после провала.
- **Жёсткие правила в `AGENTS.md:1-91`.** Research-first, запрет live-операций
  без человека, первый upload в CurseForge только вручную, секреты не в git.
- **MCP уже подключён** к DSH через `cordis.patch.yml` (stdio, абсолютные пути,
  `toolCallTimeoutMs: 180000`), инструменты видны в сессии.
- **32 теста** проходят без сети; `waf validate` и `waf package` дают реальный
  результат, `ForeverHello` — рабочий фикстур.
- **Безопасность частично заложена:** `redact()` (`core/util.mjs:289-297`),
  приоритет реального env над `.env` (`core/util.mjs:98-124`), `allowFailure`,
  `action`-запись в `run.json`, sha256 для zip.
- **Документация по MCP, Obsidian, CurseForge, GitHub Actions** — уровень выше
  среднего для внутреннего инструмента.

## 4. Находки

### P0 — блокеры, ломающие процесс уже сейчас

| ID | Находка | Доказательство | Риск |
| --- | --- | --- | --- |
| P0-1 | CI красный: ожидает 22 инструмента, фактически 23 | `.github/workflows/ci.yml:48` | Любой PR красный, доверие к CI = 0 |
| P0-2 | 31 файл не закоммичен, включая +490 строк research | `git status` | Нет тега, нет отката, нет ревью |
| P0-3 | Установленные скиллы расходятся с репозиторием | `wow-forever-analysis` DRIFT, `wow-forever-research` DRIFT | Агент выполняет устаревшие инструкции |
| P0-4 | `wow-forever-docs` не установлен | `$HOME/.dsh/skills` | Шаг document недоступен как скилл |
| P0-5 | Токены в открытом виде в двух местах | `.secrets/*` (93 B / 36 B), `.env` | Утечка при архивации каталога |
| P0-6 | `waf doctor` ложно считает sandbox-запрет отсутствием инструмента | `spawn EPERM` для node/git/uv/lua | Диагностика врёт; агент чинит не то |

### P1 — архитектурные дефекты

| ID | Находка | Доказательство |
| --- | --- | --- |
| P1-1 | MCP без annotations (`readOnlyHint`/`destructiveHint`) | `mcp-server/server.mjs:23-328` |
| P1-2 | Нет `outputSchema`/`structuredContent` — только текст | `mcp-server/server.mjs:334` |
| P1-3 | Нет resources/prompts/instructions | `mcp-server/server.mjs:567-583` |
| P1-4 | Нет валидации входа сверх JSON Schema (SDK не проверяет) | `handle()` `mcp-server/server.mjs:351-565` |
| P1-5 | `finishStage` — read-modify-write по `run.json` без блокировки | `core/run.mjs:132-162` |
| P1-6 | `dir`/`vault` принимают произвольный абсолютный путь (запись) | `waf_document`, `waf_develop` |
| P1-7 | Счётчик/версия инструментов захардкожены | `ci.yml:48`, `SERVER_INFO` `server.mjs:21` |
| P1-8 | Zip не воспроизводим: `zipSync` без фиксированного mtime | `core/package.mjs:70` |
| P1-9 | Скиллы CLI-first: `node pipeline/cli.mjs`, а spawn в DSH запрещён | все 7 `SKILL.md` |
| P1-10 | Дублирование правил: AGENTS.md, README, docs/, skills/, agents/ | 5 копий платформенных констант |

### P2 — качество и гигиена

| ID | Находка | Доказательство |
| --- | --- | --- |
| P2-1 | README заявляет «23 tests», фактически 32 | `README.md:98`, `README.md:222` |
| P2-2 | 8 ролей `agents/*.md` не используются кодом и не подключены к DSH | `grep "agents/"` пуст |
| P2-3 | `config/agent-models.json` описывает железо хоста («8-core (example)») | `config/agent-models.json` |
| P2-4 | `core/knowledge.mjs` — 1844 строки, каталог ошибок + рендер + vault в одном файле | `core/knowledge.mjs:1-1844` |
| P2-5 | Нет тестов на stages/cli/MCP-dispatch/github/curseforge | `test/run.mjs` импортирует 2 файла |
| P2-6 | `runs/` и `vault/` в `.gitignore` — знания не переносятся | `.gitignore:5,17-19` |
| P2-7 | 120 MB `.tmp` скрейпов, 28 MB `.npm-cache`, мусорный `CON` | каталог |
| P2-8 | README + 7 переводов без проверки синхронности | `README*.md` |
| P2-9 | Нет lint/typecheck/coverage/pack, CI только ubuntu | `ci.yml` |
| P2-10 | Нет `files`/`repository`/`mcpName`/`server.json` — пакет не публикуем | `package.json` |

## 5. Диагностика по осям

### 5.1 Репозиторий и процесс

Репозиторий выглядит как «один большой релиз»: один коммит, ни одного тега,
31 изменённый файл сверху. Это главный процессный риск: любая ошибка в
незакоммиченном `research.mjs` не откатывается, а ревью фактически нет.
CI настроен, но красный, поэтому не является гейтом. Ветка одна (`main`),
PR-потока нет, `CODEOWNERS` и шаблонов issue/PR нет.

Рекомендация: зафиксировать WIP отдельными осмысленными коммитами, поставить
тег `v0.1.0`, включить обязательный зелёный CI, перейти на короткоживущие
ветки и PR с ревью хотя бы для `core/` и `mcp-server/`.

### 5.2 Скиллы — главный разрыв

Сейчас скиллы — это 7 папок с одним `SKILL.md` на 53–64 строки. По форме они
корректны (frontmatter `name` + `description`, третий уровень progressive
disclosure не нужен), но:

1. **Не установлены полностью.** 6 из 7; `wow-forever-analysis` и
   `wow-forever-research` дрейфуют (копии от 25 ноября, репозиторий менялся
   1 декабря), `wow-forever-docs` отсутствует.
2. **CLI-first, а не MCP-first.** Тело каждого скилла велит агенту выполнять
   `node pipeline/cli.mjs ...`. В DSH shell-spawn запрещён (`spawn EPERM`), и
   единственный рабочий путь — инструменты `mcp__wow_addon_factory__waf_*`.
   То есть скиллы учат агента команде, которая в целевой среде не выполняется.
3. **Нет механизма установки/синхронизации.** Копирование ручное, манифеста
   версий нет, `waf skills` не существует.
4. **Нет eval.** Ни одного тест-кейса «запрос → ожидаемая последовательность
   инструментов»; качество деградирует незаметно.
5. **Дублирование.** Платформенные константы (1.60.1, 16001, Lua 5.1, пути)
   повторены в `AGENTS.md`, README, `docs/forever-platform.md` и скиллах —
   источник правды отсутствует.
6. **Описания без негативных триггеров.** Description не говорит, когда скилл
   применять *не* надо, поэтому возможны ложные срабатывания.

Целевая анатомия (профессиональный уровень):

```text
skills/wow-forever-<stage>/
  SKILL.md                 # ≤120 строк, MCP-first, триггеры + anti-триггеры
  references/forever-rules.md   # сгенерировано из core/forever.mjs
  references/error-catalog.md   # сгенерировано из core/knowledge.mjs
  evals/evals.json         # 5–10 кейсов: prompt → expected tool calls
```

### 5.3 MCP как сервис

Инструменты работают и возвращают Markdown, но по современному MCP-протоколу
сервер использует лишь малую часть контракта:

| Возможность | Есть | Комментарий |
| --- | --- | --- |
| Tool annotations | нет | клиент не знает, что `waf_list_runs` безопасен, а `waf_publish_*` — нет |
| `outputSchema` / `structuredContent` | нет | агент парсит текст, а не структуру |
| Resources | нет | `run.json` и vault не читаются как ресурсы |
| Prompts | нет | нет готовых «research addon», «release addon» |
| Server instructions | нет | нет глобальных правил поведения |
| Progress notifications | нет | долгий research может превысить клиентский таймаут |
| Валидация входа | частично | SDK не проверяет схемы; `dir` — любой путь |
| Конкурентность | нет | два агента могут перезаписать `run.json` |
| Версия сервера | хардкод | `0.1.0` в двух местах |
| Контрактные тесты | нет | smoke не входит в `npm test` |
| Упаковка | нет | `private: true`, нет `server.json`, нет npm-пути |

Отдельно: `waf_run_stage` конвертирует camelCase→kebab (`server.mjs:342-349`),
но guard live-deploy смотрит сырой `flags.confirmLive` (`server.mjs:559`).
Это работает, но хрупко: любой новый флаг легко разъедется между слоями.
`waf_publish_curseforge` берёт `CF_API_TOKEN ?? CURSEFORGE_API_KEY`
(`server.mjs:472`) — при отсутствии upload-токена молча уйдёт search-ключ.

### 5.4 Агентные роли

`agents/*.md` — восемь качественно написанных ролей, но код их не читает
(`grep "agents/"` по `core/`, `pipeline/`, `mcp-server/` пуст), DSH-пресетов
нет, `waf_agent_route` отдаёт только модель. Итог: «роли» — документация,
а не исполняемая единица. Профессиональный вариант — сделать роль
контрактом: `waf_agent_route` возвращает `{provider, model, effort, prompt,
toolPolicy}` из `agents/*.md`, а оркестратор спавнит субагента по этому
контракту; тест проверяет, что каждая роль имеет prompt и маршрут.

### 5.5 Документация и единый источник правды

Документации много (10 файлов + 4 ADR + 8 README), и она уже расходится с
кодом: счётчик тестов, счётчик инструментов, «23 tools» против CI. Платформа
описана в четырёх местах. Профессиональное решение — генерировать всё
производное из одного машинного контракта:

```text
config/contracts.json  (client, toc, tmi, projectId, stages, gates, tools)
        │
        ├─> docs/mcp-tools.md          (генерация, diff в CI)
        ├─> skills/*/references/*.md   (генерация, diff в CI)
        ├─> README счётчики/бейджи     (генерация)
        └─> CI assertions (tools.length, tests.count)
```

### 5.6 Гигиена и безопасность

- `.secrets/github_token` и `.secrets/curseforge_token` лежат рядом с `.env`,
  где те же токены продублированы; в MSYS права выглядят как `rwxrwxrwx`
  (ACL Windows нужно проверить отдельно). Любой архив каталога = утечка.
- `CON` (35 байт, `Username for 'https://github.com': `) — артефакт
  сорванного `git push`; мусор.
- `wow-addon-factory/.tmp` — 120 MB HTML-скрейпов; кэш поиска должен жить в
  `%LOCALAPPDATA%` с TTL, а не в репозитории.
- `CURSEFORGE_API_KEY` не задан: research деградирует до GitHub + directory
  (в последнем прогоне прошёл, но покрытие partial), поэтому дубликаты
  ловятся хуже. Это не блокер, но качественная дыра.
- Последний прогон `runs/20261129-writ-crate-profit` заблокирован:
  `test` упал на `audit_warnings`, `deploy` — на CurseForge. Артефакты и
  dist на месте, то есть проблема не в коде фабрики, а в гейтах/данных.

## 6. Целевая картина «профессиональных рельсов»

```text
                    ┌──────────────────────────────┐
                    │ config/contracts.json        │  единственный источник
                    │ platform, stages, gates,     │  правды
                    │ tools, roles                 │
                    └──────────────┬───────────────┘
                                   │ generate
        ┌──────────────────────────┼──────────────────────────┐
        ▼                          ▼                          ▼
  MCP schemas/annotations    docs/mcp-tools.md          skills/references/
  mcp-server/server.mjs      README counters            evals/
        │                          │                          │
        ▼                          ▼                          ▼
  npm @ckpei/waf-mcp        docs sync check            skills install/check
  server.json + DSH bundle  CI diff gate                (манифест + sha256)
        │
        ▼
  DSH: MCP-строка + 7 скиллов + 8 ролей-контрактов
```

Три принципа:

1. **Один источник, всё остальное генерируется.** Ни один счётчик и ни одна
   платформенная константа не живут в двух файлах.
2. **Скилл = MCP-first инструкция + eval.** CLI остаётся для людей и CI, но
   агент всегда идёт через `waf_*`.
3. **MCP = контракт, а не if-chain.** Annotations, схемы вывода, ресурсы,
   prompts, валидация, блокировки, версия из `package.json`, контрактные тесты.

## 7. План

### Фаза 0 — стабилизация (0,5–1 день)

| # | Действие | DoD |
| --- | --- | --- |
| 0.1 | Разбить WIP на 3–5 коммитов, поставить тег `v0.1.0` | `git status` чист, тег есть |
| 0.2 | Починить CI: счётчик из кода, а не из литерала | CI зелёный на `main` |
| 0.3 | Вынести секреты из `.secrets/` в окружение/хранилище, удалить дубли и `CON` | в каталоге нет токенов |
| 0.4 | `waf doctor`: `spawn EPERM` → `SKIP (sandbox)`, проверка версий через `process.versions` | doctor не даёт ложных WARN |
| 0.5 | Удалить `.tmp` из репозитория, кэш → `%LOCALAPPDATA%` с TTL | дерево < 5 MB |

### Фаза 1 — рельсы (5–8 дней)

| # | Действие | DoD |
| --- | --- | --- |
| 1.1 | `config/contracts.json` + `waf docs sync` | docs/README/скиллы генерируются, CI diff пуст |
| 1.2 | `waf skills install/check` с манифестом и sha256 | 7/7 установлено, `check` = 0 drift |
| 1.3 | Переписать 7 `SKILL.md` на MCP-first + anti-триггеры | каждый скилл начинает с `waf_*`, CLI — fallback |
| 1.4 | MCP annotations + `outputSchema` + `structuredContent` для стадий/списков | клиент видит read-only/destructive |
| 1.5 | Контрактные тесты MCP в `npm test`: tools/list snapshot, ошибки, live-guard, path traversal | 10+ тестов, smoke в CI |
| 1.6 | Блокировка `run.json` + атомарная запись | параллельные вызовы не теряют гейты |
| 1.7 | Ограничение путей записи (`assertWithin(ROOT)`) | `dir: C:\Windows` → отказ |
| 1.8 | eslint + prettier + `tsc --noEmit --checkJs` + `c8` (порог 70% по `core/`) | CI: lint, typecheck, coverage |
| 1.9 | CI: ubuntu + windows, `npm pack --dry-run` ассерты, `permissions: contents: read` | матрица 2×2 зелёная |

### Фаза 2 — продукт (10–15 дней)

| # | Действие | DoD |
| --- | --- | --- |
| 2.1 | MCP resources: `waf://runs`, `waf://runs/{id}`, `waf://vault/errors` | run читается без инструмента |
| 2.2 | MCP prompts: `waf-research`, `waf-release`, `waf-deploy` + instructions | клиент видит готовые сценарии |
| 2.3 | Progress notifications для research/audit | долгие вызовы не таймаутят молча |
| 2.4 | Роли как контракт: `waf_agent_route` отдаёт prompt + toolPolicy; тест на 8 ролей | роль = исполняемая единица |
| 2.5 | `server.json` + npm-пакет `@ckpei/waf-mcp` (`files`, `mcpName`, provenance) | `npx @ckpei/waf-mcp` работает |
| 2.6 | DSH-бандл: MCP-строка + 7 скиллов + 8 ролей, установка одной командой | чистая машина → рабочий агент |
| 2.7 | `evals/evals.json` на каждый скилл + прогон в CI | 5+ кейсов, pass rate ≥ 90% |
| 2.8 | Воспроизводимый zip (фиксированный mtime) + публикация sha256 | два билда дают одинаковый sha256 |
| 2.9 | Разбить `knowledge.mjs` на `catalog/`, `render/`, `vault/`; сгенерировать `references/error-catalog.md` | ни один файл > 600 строк |
| 2.10 | Windows-специфика в CI (пути, `.cmd`, `Program Files\node`) | тесты на windows-latest |

### Фаза 3 — эксплуатация (ongoing)

| # | Действие | DoD |
| --- | --- | --- |
| 3.1 | Changesets + `CHANGELOG.md` + semver-теги + GitHub Release | каждый релиз выпущен процессом |
| 3.2 | Наблюдаемость: JSON-логи в stderr (`tool`, `runId`, `duration`, `redact`) | инцидент разбирается по логам |
| 3.3 | Политика `runs/`: артефакты в CI, `waf runs prune --keep 10` | диск не растёт |
| 3.4 | Безопасность: `npm audit`, gitleaks, пиннинг actions по SHA | 0 high, 0 токенов в истории |
| 3.5 | Метрики: CI green %, drift = 0, coverage, time-to-release | дашборд в README-бейджах |

**Суммарно:** ~1 день стабилизации, 1,5 недели рельсов, 3 недели продукта,
дальше — регулярная эксплуатация.

## 8. Definition of Done «профессиональные рельсы»

- [ ] CI зелёный, обязателен для merge; счётчики не захардкожены.
- [ ] Все производные документы генерируются из `config/contracts.json`.
- [ ] 7/7 скиллов установлены, `waf skills check` = 0 drift.
- [ ] Каждый скилл MCP-first, имеет references и evals; pass rate ≥ 90%.
- [ ] MCP: annotations, outputSchema, resources, prompts, instructions, progress.
- [ ] Валидация входа и ограничение путей записи.
- [ ] `run.json` защищён блокировкой и атомарной записью.
- [ ] Версия сервера берётся из `package.json`.
- [ ] Контрактные тесты MCP входят в `npm test` и CI.
- [ ] lint + typecheck + coverage (≥ 70% `core/`) в CI.
- [ ] `npm pack` не содержит `.env`, `runs/`, `.tmp`.
- [ ] Zip воспроизводим, sha256 публикуется.
- [ ] Пакет публикуется в npm (или явно задокументировано, почему нет).
- [ ] DSH-бандл ставит MCP + скиллы на чистой машине.
- [ ] Роли исполняемы: prompt + маршрут + toolPolicy, тест на 8 ролей.
- [ ] Windows в CI-матрице.
- [ ] Тег и CHANGELOG на каждый релиз.
- [ ] В каталоге нет токенов, мусорных `CON` и 120 MB кэшей.
- [ ] README и переводы синхронны (проверка в CI).
- [ ] `waf doctor` не путает sandbox с отсутствием инструмента.

## 9. Метрики

| Метрика | Сейчас | Цель |
| --- | --- | --- |
| CI green на `main` | нет | 100% |
| Дрейф скиллов | 3 (2 drift + 1 missing) | 0 |
| Инструментов MCP | 23 (CI ждёт 22) | 23, счётчик из кода |
| Покрытие тестами | только `core/` | ≥ 70% `core/` + MCP-контракт |
| Тегов / релизов | 0 | ≥ 1 на фазу |
| Время до релиза аддона | вручную | ≤ 30 мин через DSH |
| Токены в рабочих файлах | 2 файла | 0 |

## Приложение A. Команды проверки

```bash
cd wow-addon-factory
npm test
node mcp-server/server.mjs < test/mcp-smoke.jsonl | head -40
node pipeline/cli.mjs doctor
git status --porcelain; git tag; git log --oneline -3
diff -r skills ~/.dsh/skills   # ожидаемо: 1 missing, 2 drift — сейчас
```

## Приложение B. Пример annotations

```js
{ name: "waf_list_runs", annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false } }
{ name: "waf_research",  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } }
{ name: "waf_publish_github", annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } }
{ name: "waf_deploy_stage", annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false } }
```
