# Фабрика аддонов WoW Forever

[English](README.md) | **Русский** | [简体中文](README.zh-CN.md) | [Español](README.es.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | [Português (BR)](README.pt-BR.md) | [日本語](README.ja.md)

Фабрика аддонов для **World of Warcraft: Forever** (клиент `1.60.1`, TOC `## Interface: 16001`, Lua 5.1, mainline API), которая закрывает полный цикл:

```
intake -> research -> analysis -> develop -> test -> version -> deploy -> verify -> document
```

Это инструментарий, шаблон, гейты и инструкции для агентов. Каждый созданный аддон живёт в **отдельном** GitHub-репозитории и публикуется в CurseForge (Forever), опционально — в Wago.

Главный принцип: **сначала доказать, что аддон ещё не написан.** Если похожий аддон уже работает на Forever, дешевле взять его, расширить или форкнуть, чем писать заново. Решение и обоснование фиксируются в `analysis.json`, а не в чате.

**Пайплайн жёстко останавливается**, если найден похожий Forever-аддон (`blocked`, не failed): `develop` ничего не пишет, пока вы не возьмёте/расширите/форкнете его или не передадите `--build --reason "почему это не дубль"`.

Если источник поиска недоступен (нет `CURSEFORGE_API_KEY`, отклонён токен GitHub), research тоже останавливается, а не делает вид, что идея уникальна; `--allow-partial` — осознанно принять неполную проверку.

> Статус: `0.1.0`, ранняя версия. CLI, MCP-схемы и формат vault могут меняться. Dry-run проверен; live-публикация требует ваших собственных токенов.

---

## Зачем это нужно

Большинство генераторов аддонов заканчиваются на «вот файл Lua». Здесь аддон — это небольшой релиз: ресёрч существующих решений, классификация совместимости с Forever, гейты скаффолда, линт Lua 5.1, валидный zip, версионирование, публикация через GitHub API, повторная проверка артефакта и связанная база знаний обо всех сбоях.

| Слой | Где | Назначение |
|---|---|---|
| Детерминированное ядро | `core/` | TOC, Lua 5.1, XML, упаковка, semver, GitHub API, CurseForge API, ресёрч, аудит, состояние прогона |
| Pipeline CLI (`waf`) | `pipeline/` | Стадии, гейты, артефакты, команды для человека и агентов |
| MCP-сервер | `mcp-server/server.mjs` | 24 stdio-инструмента с title, annotations и валидацией схем: ресёрч, разработка, тест, деплой, документация, маршрутизация моделей, проверка скиллов |
| Шаблон аддона | `templates/addon/` | TOC 16001, Lua-каркас, `.pkgmeta`, CI и release workflow |
| Агенты | `agents/` | Роли, зоны ответственности, handoff |
| Скиллы | `skills/` | MCP-first инструкции по стадиям с references/evals; `waf skills check` ловит дрейф установленных копий |
| Obsidian-vault | `vault/` (генерируется) | Связанный граф прогонов, аддонов, релизов, диагностики и ошибок гейтов |
| Документация | `docs/` | Платформа, пайплайн, GitHub Actions, CurseForge, MCP, модели, ADR |

## Требования

- **Node.js 20+** и npm — единственное обязательное требование.
- Опционально: `git` для локальных changelog/тегов, Python 3.9+ или `uv` для `addon-auditor`, локальный клиент WoW Forever для smoke-проверок.
- Для dry-run токены не нужны. Для live-публикации нужны переменные окружения, см. [Настройка](#настройка).

## Быстрый старт

```bash
git clone https://github.com/<your-login>/wow-forever-addon-factory.git
cd wow-forever-addon-factory
npm install
cp .env.example .env        # опционально; заполняйте только для live
```

Создайте прогон и проведите его по пайплайну:

```bash
# 1. Зафиксировать замысел и критерии приёмки.
node pipeline/cli.mjs init my-addon \
  --name "MyAddon" \
  --description "A small quality-of-life addon for WoW Forever." \
  --must-have "feature one" \
  --must-have "feature two"

# Будет напечатан id прогона, например 20261127-my-addon.
# 2. Все стадии. Остановка на первом упавшем гейте.
node pipeline/cli.mjs run 20261127-my-addon
```

`waf run` останавливается на первом упавшем гейте и печатает команду для перезапуска стадии. Деплой по умолчанию **dry-run**: ничего не создаётся и не загружается без `--live`.

Аддон создаётся в `addons/<AddonName>/` (каталог в этом репозитории в `.gitignore`). Готовый сгенерированный пример лежит в [`examples/ForeverHello`](examples/ForeverHello) — его можно изучить без запуска пайплайна.

### Отдельные стадии

```bash
waf init       <slug> --name "Title" --description "..." --must-have "..."
waf research   <run-id> --query "cooldown timer" --directory-pages 6
waf analysis   <run-id> [--build --reason "..."]            # --build = осознанно писать новое
waf develop    <run-id> --owner <gh-user>    # скаффолд; --source <dir> для порта
waf test       <run-id> [--strict]
waf version    <run-id> --bump minor --notes "- Added ..."
waf deploy     <run-id> --owner <gh-user> --curse-id 123456 [--live]
waf verify     <run-id>
waf document   <run-id> [--vault ./vault]    # связанные заметки Obsidian
waf document   --all                         # пересобрать весь vault
waf knowledge  "<симптом>" [--limit 20]      # поиск известных ошибок до диагностики
```

Здесь `waf` — это `node pipeline/cli.mjs`. Можно поставить глобально через `npm link` или использовать `npm run waf -- <args>`.

Другие команды:

```bash
waf list                    # все прогоны
waf status <run-id>         # run.json как JSON
waf next <run-id>           # следующая стадия и точная команда
waf doctor                  # окружение и готовность токенов
waf platform                # константы и правила Forever
npm test                    # node:test (45 тестов)
npm run agents -- matrix    # роли -> provider/model
```

## Пайплайн и гейты

| Стадия | Что происходит | Ключевые гейты | Артефакт |
|---|---|---|---|
| **intake** | Замысел, must-have, имя, целевой Interface | `name`, `feature_spec`, `must_have`, `interface_target` | `run.json`, `spec.json` |
| **research** | CurseForge API, GitHub Search, каталоги Forever | `sources_attempted`, `candidates_found`, `forever_classified`, `coverage_complete`, `duplicate_screened` | `research.json` |
| **analysis** | Совместимость с Forever, покрытие требований, поддержка, лицензия | `decision` (adopt/extend/fork/build), `rationale`, `no_existing_addon`, `forever_supported` | `analysis.json` |
| **develop** | Скаффолд из шаблона или копия исходников | `toc_present`, `toc_interface` = 16001, `toc_files`, `lua_lint`, `xml_valid` | `develop.json`, аддон |
| **test** | Встроенный аудит + внешний `addon-auditor`, если доступен; сборка zip | `audit_errors`, `package_build`, `zip_toc`, `zip_interface` | `test.json`, `dist/*.zip` |
| **version** | Semver, `## Version` во всех TOC, changelog из git | `semver`, `toc_updated`, `changelog` | `version.json` |
| **deploy** | GitHub repo + push через HTTPS API, тег/release, CurseForge | `github`, `curseforge`, `tag`, `live_confirmed` | `deploy.json` |
| **verify** | Повторная проверка zip/TOC, GitHub, CurseForge | `zip_interface`, `zip_installable`, `github_reachable`, `curseforge_tracked` | `verify.json` |
| **document** | Граф Obsidian: прогон, аддон, релиз, ошибки гейтов, диагностика | `vault_ready`, `notes_written`, `diagnostics_logged`, `errors_indexed`, `links_resolve` | `document.json`, `vault/` |

Состояние прогона — в `runs/<YYYYMMDD>-<slug>/run.json`: статусы, попытки, гейты, события. Гейты — исполняемые проверки, а не текст в промпте; упавший гейт останавливает `waf run`.

## Что создаёт шаблон

- TOC с `## Interface: 16001`, `## Version`, `## SavedVariables` и опциональными `## X-Curse-Project-ID` / `## X-Wago-ID`.
- Lua 5.1 с небольшим каркасом событий и утилит, без `goto`, `//`, битовых операторов, `loadstring`, `RunScript`, `require`.
- Проверку Lua 5.1 и XML, включая правила secure-шаблонов.
- `tools/validate.py` и `tools/package.py` для локальных/CI-проверок.
- `.pkgmeta`, `LICENSE`, `README.md`, `CHANGELOG.md`.
- `.github/workflows/ci.yml` и `release.yml` (BigWigsMods/packager `v2.7.0`, `-g 1.60.1`).
- Zip с ровно одним верхним каталогом и валидным TOC Forever.

## Ограничения платформы Forever

Проверяются ядром и описаны в [docs/forever-platform.md](docs/forever-platform.md):

- Только Lua **5.1**. Нет `goto`, `//`, битовых операторов, `loadstring`, `RunScript`, `require`, `io.*`, опасного `os.*`.
- **Secret values**: в бою часть чисел нельзя сравнивать/складывать. Проверяйте `issecretvalue`, UI должен переживать `nil`.
- **Realm ID** может быть пустым; не строить уникальные ключи без fallback.
- **Защищённые действия** — только через secure-шаблоны.
- Установка: `World of Warcraft/_forever_/Interface/AddOns/<Addon>`.
- Клиент `1.60.1`, Interface `16001`, тип game version CurseForge `88568`.

## MCP-сервер

Сервер — stdio-транспорт над теми же стадиями, что и CLI. Возвращает JSON, не исполняет произвольный код; аргументы проверяются по inputSchema, запись ограничена путями фабрики (`WAF_ALLOWED_ROOTS`).

```bash
node mcp-server/server.mjs   # stderr: "wow-addon-factory MCP server ready (24 tools)"
```

Регистрация в `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (полный пример — в [docs/mcp-setup.md](docs/mcp-setup.md)):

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

Инструменты видны как `mcp__wow_addon_factory__*` в новой сессии. Live-операции требуют `dryRun: false` (publish-инструменты) либо `live: true` **и** `confirmLive: true` (стадии). Полный список: [docs/mcp-tools.md](docs/mcp-tools.md).

## Obsidian-база знаний

`waf document` пишет связанный граф в `./vault` (переопределяется `--vault <dir>` или `WAF_VAULT_DIR`):

- **Аддон** — хаб: прогоны, релизы, диагностика, открытые ошибки.
- **Прогон** ссылается на аддон, текущий релиз, таблицу ошибок гейтов и диагностику.
- **Релиз** ссылается на аддон, прогон, предыдущий/следующий релиз, ошибки и диагностику этой версии.
- **Ошибка** накапливает случаи и ссылается на аддон, релиз и диагностику.
- **Диагностика** описывает попытку стадии и начинается с `## Связи`.

Генерируемые блоки ограничены `<!-- waf:start -->` / `<!-- waf:end -->`; всё, что вы написали вне них, сохраняется при перегенерации. `waf document --all` пересобирает все прогоны после обновления фабрики/шаблона. Подробнее: [docs/obsidian.md](docs/obsidian.md).

## Роли агентов и модели

Восемь ролей: `orchestrator`, `researcher`, `analyst`, `developer`, `tester`, `release-manager`, `deployer`, `documentarian`. Границы ответственности и handoff — в [docs/agent-roles.md](docs/agent-roles.md).

Маршрутизация — в [`config/agent-models.json`](config/agent-models.json): облачный DeepSeek для длинного контекста и анализа, локальные Ollama-модели для механических ролей, с объявленными fallback. Проверка:

```bash
npm run agents -- matrix
node core/agent-models.mjs check --ollama
```

Локальный роут опционален. Если Ollama нет — поставьте облачные модели в конфиге или используйте CLI без запуска агентов.

## Настройка

Скопируйте `.env.example` в `.env` и заполните только нужное:

| Переменная | Назначение |
|---|---|
| `GITHUB_TOKEN` | GitHub PAT с правами на создание репозиториев и contents (live publish) |
| `GITHUB_OWNER` | Логин/owner по умолчанию для публикуемых аддонов |
| `CURSEFORGE_API_KEY` | Read-only ключ CurseForge Core API (ресёрч/проверка) |
| `CF_API_TOKEN` | Токен автора CurseForge для загрузки (**не** API-ключ) |
| `CURSEFORGE_PROJECT_ID` | Числовой id проекта CurseForge по умолчанию |
| `WAGO_API_TOKEN` / `WAGO_PROJECT_ID` | Опциональная публикация в Wago Addons |
| `WOW_FOREVER_PATH` | Опциональный локальный клиент WoW Forever для smoke-проверок |
| `WAF_VAULT_DIR` | Опциональный каталог vault по умолчанию |

Секреты читаются только из окружения процесса; MCP-схемы не принимают токены аргументами. `.env` в `.gitignore`. Не вставляйте токены в issues, коммиты и логи.

## Модель безопасности

- **Dry-run по умолчанию.** `waf deploy` и publish-инструменты MCP ничего не делают без `--live` / `dryRun: false`.
- **Live требует явного подтверждения.** Стадии требуют одновременно `live: true` и `confirmLive: true`.
- **Первый файл CurseForge — вручную.** Проект проходит модерацию только после первой загрузки в дашборде. Используйте `--first-upload-manual`, затем `--manual-upload-confirmed`.
- **Один owner на стадию.** Tester не правит код, developer не подписывает свой релиз, deployer не аппрувит свой деплой.
- **Redaction.** Сообщения об ошибках проходят через вычистку токенов. Не логируйте окружение целиком.

## Тесты и CI

```bash
npm test          # node:test, 45 тестов, сеть не нужна
npm run test:ci   # тот же набор для CI
```

Покрыты парсинг TOC, Lua/XML, semver, changelog, упаковка, слияние результатов ресёрча, граф vault (включая битые ссылки), маршрутизация агентов и реестр MCP-инструментов. Тесты используют временные каталоги; единственная фикстура — [`examples/ForeverHello`](examples/ForeverHello). GitHub Actions гоняет набор на Node 20 и 22 через [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Структура репозитория

```
wow-addon-factory/
  core/             # детерминированное ядро (ESM, без сборки)
  pipeline/         # CLI и стадии
  mcp-server/       # stdio MCP-сервер
  templates/addon/  # шаблон нового аддона
  examples/         # сгенерированный пример аддона
  addons/           # ваши аддоны (git-ignored)
  runs/             # состояние и артефакты прогонов (git-ignored)
  vault/            # Obsidian-база знаний (git-ignored)
  agents/           # инструкции ролей
  skills/           # скиллы агентов
  docs/             # документация и ADR
  test/             # node:test + вход MCP smoke
```

## Документация

- [Архитектура](docs/architecture.md)
- [Пайплайн и гейты](docs/pipeline.md)
- [Платформа WoW Forever](docs/forever-platform.md)
- [MCP-инструменты](docs/mcp-tools.md)
- [Подключение MCP](docs/mcp-setup.md)
- [Changelog](CHANGELOG.md)
- [GitHub Actions](docs/github-actions.md)
- [CurseForge](docs/curseforge.md)
- [Агенты и handoff](docs/agent-roles.md)
- [Obsidian-vault](docs/obsidian.md)
- [Модели агентов](docs/model-routing.md)
- [ADR](docs/adr/)

## Известные ограничения

- `addon-auditor` опционален. Без него используется встроенный fallback-аудит, и это фиксируется в `test.json`.
- Live-публикация в GitHub/CurseForge требует ваших токенов и реального project id; в свежем клоне проверен dry-run.
- CurseForge без API-ключа даёт 0 кандидатов и помечает источник как `blocked`, а не молча пустой список.
- Некоторые окружения запрещают дочерние процессы. Публикация в GitHub поэтому идёт через HTTPS Git Data API; локальный `git` нужен только для changelog/тегов и безопасно деградирует.
- `waf skills install` пишет в `$DSH_HOME/skills`; под sandbox только с workspace нужен явный доступ, иначе `waf skills check` показывает дрейф.
- `evals/evals.json` фиксирует ожидаемые первый инструмент и обязательные шаги, но оценки проверяются вручную — автотеста скоринга пока нет.

## Участие

Issues и pull requests приветствуются. Сначала прочитайте [CONTRIBUTING.md](CONTRIBUTING.md) и [SECURITY.md](SECURITY.md). Не коммитьте сгенерированные аддоны, состояние прогонов, содержимое vault и токены.

## Лицензия

MIT. См. [LICENSE](LICENSE). Шаблон и скиллы можно использовать в своих аддонах; сохраняйте атрибуцию при форке чужих аддонов.
