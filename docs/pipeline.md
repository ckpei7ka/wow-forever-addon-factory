# Пайплайн и гейты

## Обзор

```
intake → research → analysis → develop → test → version → deploy → verify → document
```

Каждая стадия:

1. проверяет предпосылки (все предыдущие стадии `passed`/`skipped`, иначе нужен `--force`);
2. выполняет работу и пишет артефакт в `runs/<id>/`;
3. прогоняет гейты;
4. фиксирует `status`, `gates`, `attempts` в `run.json`.

`waf run <id>` идёт по стадиям с текущей до `document` включительно и останавливается на первой, где есть `FAIL`.

## Стадии

### 1. intake

```bash
waf init my-addon --name "MyAddon" \
  --description "Что делает аддон и для кого" \
  --must-have "критерий 1" --must-have "критерий 2" \
  [--nice-to-have "..."] [--author "..."] [--version 0.1.0]
```

Гейты: `name` (Lua-совместимый идентификатор), `feature_spec` (≥10 символов), `must_have` (≥1), `interface_target`, `repo_mode`.
Артефакты: `run.json`, `spec.json`.

`--must-have` — это не маркетинг, а критерии приёмки. По ним `analysis` считает покрытие существующих аддонов. Формулируйте проверяемо: «таймер кулдаунов», «сохранение настроек между сессиями», а не «удобный».

### 2. research

```bash
waf research <id> [--query "cooldown timer"] [--directory-pages 6] \
  [--no-curseforge] [--no-github] [--no-directory] [--allow-empty] [--allow-partial]
```

Research не отправляет в поиск длинное описание аддона. Из `name`, `description` и `must-have` строятся 3–5 коротких запросов (2–3 слова): имя, разбитое по camelCase, его первые слова, имя + самый сильный доменный термин. Один общий длинный запрос — главная причина, по которой похожие аддоны раньше не находились.

Источники:

- **CurseForge API** — `gameId=1`, классификация `1.60.1`; нужен **`CURSEFORGE_API_KEY`** (read-only ключ поиска). `CF_API_TOKEN` — это токен загрузки, для поиска он не подходит. Без ключа источник помечается `blocked`, `coverage: partial`, и это **не является доказательством уникальности**.
- **GitHub Search** — `q="<query> (wow OR warcraft) addon"`, опционально `GITHUB_TOKEN` для лимитов.
- **Каталоги Forever** — `wowforeveraddons.com/best` и `azeroth.wiki/forever/addons`; список кэшируется в `.tmp/wowforever-directory.json` (7 дней) и **фильтруется по терминам запроса**, а не скармливается целиком.

`.env` в корне репозитория загружается автоматически (`loadEnv`), реальные переменные окружения не перезаписываются. Если `GITHUB_TOKEN` отклонён (HTTP 401/403), поиск повторяется анонимно — устаревший токен не должен ослеплять проверку дублей.

Если хотя бы один источник недоступен, `coverage_complete` **не проходит**, и research останавливает пайплайн (`blocked`): неполная проверка не доказывает уникальность. Осознанно принять неполную проверку можно флагом `--allow-partial`; тогда в `research.json` остаётся `coverage: partial` и предупреждение.

Гейты: `sources_attempted`, `candidates_found` (или `--allow-empty`), `forever_classified`, `coverage_complete`, `duplicate_screened`.

У каждого кандидата есть `relevance {nameScore, domainScore, mustScore, risk, reasons}`. Итоговый `duplicateRisk`:

- `high` — точное имя, либо Forever-аддон с сильным совпадением имени и домена (`stopRecommended: true`);
- `medium` — частичное совпадение;
- `low` — совпадений нет.

При `high` research пишет `STOP RECOMMENDED` с именем и URL ближайшего аддона и **не даёт analysis пройти дальше без явного override**. Артефакт: `research.json` — `{ query, queries, terms, sources, candidates, duplicateRisk, stopRecommended, closest, coverage, notes }`.

### 3. analysis

```bash
waf analysis <id> [--build --reason "почему это не дубль"]
```

Для каждого кандидата:

- покрытие `must-have` по фразам и по токенам (`coverage`);
- совпадение имени (`nameScore`);
- поддержка Forever (`supportsForever`, `foreverEvidence`);
- свежесть (`daysSinceUpdate < 120` — active, `< 400` — stale);
- лицензия/риски;
- блокеры (нет Forever-сборки, заброшен, не та версия игры).

Решение:

| Решение | Условие | Что делать |
|---|---|---|
| `adopt` | Forever + покрытие ≥ 0.7 + не заброшен | не писать код, использовать существующий |
| `extend` | Forever + покрытие ≥ 0.35 | PR/модуль к существующему |
| `fork` | покрытие ≥ 0.5, или ≥ 0.3 при downloads > 50k | форк/порт с сохранением лицензии |
| `build` | иначе | новый аддон |

**Жёсткая остановка.** Если решение `adopt`/`extend`/`fork`, либо `duplicateRisk = high`, пайплайн получает статус `blocked` (не `failed`), `analysis.no_existing_addon` FAIL, а `develop` отказывается создавать файлы. Сообщение содержит имя и URL аддона и следующий шаг: использовать, отправить PR или форкнуть.

`--build` — осознанный override, но **только вместе с `--reason`**: без причины override невалиден, решение остаётся честным, а пайплайн стоит. С причиной выбор фиксируется в `analysis.json.override {requested, reason, valid, at}` и `run.json`, и `develop` разрешён.

Гейты: `research_present`, `decision`, `rationale`, `no_existing_addon`, `override_recorded`, `forever_supported` (для adopt/extend).
Артефакт: `analysis.json` — `{ decision, primary, alternatives, rationale, risks, duplicateRisk, override, nextAction }`.

### 4. develop

```bash
waf develop <id> [--source <dir>] [--owner <gh-user>] [--force] [--no-git-init]
```

- если `run.decision.value !== "build"` и нет валидного `override`, стадия возвращает `blocked` и **ничего не создаёт и не перезаписывает**;
- без `--source`: скаффолд из `templates/addon/` (TOC 16001, Lua-каркас, CI, release workflow);
- с `--source`: копия существующего аддона для порта/форка (исключаются `.git`, `dist`, `node_modules`);
- `--owner` подставляет GitHub-владельца в README/TOC;
- `--no-git-init` — не пытаться сделать локальный git (полезно в песочнице).

Гейты: `addon_dir`, `toc_present`, `toc_interface` (16001), `toc_files`, `lua_lint`, `xml_valid`.
Артефакт: `develop.json` + сам аддон.

### 5. test

```bash
waf test <id> [--strict]
```

Порядок:

1. внешний `addon-auditor`, если найден (JSON → SARIF → Markdown);
2. иначе fallback: TOC, Lua 5.1, XML, SavedVariables без `ADDON_LOADED`, combat-данные без `issecretvalue`, realm ID;
3. сборка zip через `fflate` с одним верхним каталогом;
4. проверка TOC внутри zip и `Interface: 16001`.

Гейты: `audit_errors`, `audit_warnings` (только `--strict`), `package_build`, `zip_toc`, `zip_interface`, `zip_layout`.
Артефакт: `test.json` + `dist/<Name>-<version>.zip`.

`addon-auditor` не обязателен. В `test.json` есть `audit.mode: "external" | "fallback"`; CI не должен падать из-за его отсутствия.

### 6. version

```bash
waf version <id> --bump patch|minor|major|prerelease
waf version <id> --set 1.2.0 --notes "- Added ..."
waf version <id> --tag          # локальный annotated tag, если git доступен
```

- проверяет semver и монотонность (down-grade запрещён без `--allow-downgrade`);
- переписывает `## Version:` во **всех** TOC аддона;
- changelog: `--notes` или git-история от последнего тега; вставляет секцию `## [x.y.z]` в `CHANGELOG.md`;
- опционально ставит annotated tag.

Гейты: `semver`, `toc_updated`, `changelog`, `tag` (если запрошен).
Артефакт: `version.json`.

### 7. deploy

```bash
# dry-run (по умолчанию): показывает, что будет сделано
waf deploy <id> --owner my-gh --curse-id 123456

# live: создаёт repo, push, tag, release, upload
waf deploy <id> --owner my-gh --curse-id 123456 --live

# самый первый файл в CurseForge — вручную
waf deploy <id> --owner my-gh --curse-id 123456 --live --first-upload-manual
# после ручной загрузки:
waf deploy <id> --owner my-gh --curse-id 123456 --live --first-upload-manual --manual-upload-confirmed
```

GitHub (live):

1. `POST /user/repos` или `/orgs/<org>/repos`;
2. push файлов через Git Data API (blob → tree → commit → ref), без локального git;
3. annotated tag через `POST /git/refs`, release через `POST /releases`.

CurseForge (live):

1. `GET /api/game/versions`, найти `gameVersionTypeID = 88568` и `name = "1.60.1"`;
2. `POST /api/projects/{id}/upload-file`, `X-Api-Token`, multipart `metadata` + `file`;
3. вернуть `fileId`.

Гейты: `zip`, `github`, `curseforge`, `tag`, `live_confirmed`.
Артефакт: `deploy.json` — `{ live, zip, github, curseforge, tagPush, release, manualUploadRequired }`.

### 8. verify

```bash
waf verify <id>
```

- zip существует, читается, внутри ровно один верхний каталог;
- TOC внутри zip с `Interface: 16001`;
- GitHub repo доступен (при токене);
- CurseForge файл/проект отслеживается.

Гейты: `zip_present`, `zip_interface`, `zip_installable`, `github_reachable`, `curseforge_tracked`.
Артефакт: `verify.json`.

### 9. document

```bash
waf document <id> [--vault ./vault]
waf document --all
waf knowledge "<симптом>" [--limit 20] [--json]
```

Пишет Obsidian-vault как связный граф: заметку прогона, аддона, релиза, по одной заметке на каждый упавший гейт (`ERR-<stage>-<gate>`) и диагностику на каждую запускавшуюся стадию. Релиз ссылается на аддон, прогон, предыдущий/следующий релиз, ошибки и диагностику; диагностика — на прогон, аддон, релиз и ошибки стадии; ошибка накапливает аддоны, релизы и диагностики. Ошибки дедуплицируются по гейту, а встречи дописываются в «Встречался в». Машинный блок ограничен маркерами `<!-- waf:start -->`/`<!-- waf:end -->`, ручные заметки сохраняются.

`--all` проходит по всем прогонам и пересобирает vault; он нужен после обновления фабрики, изменения контракта связей или публикации новой версии — так старый релиз получает ссылку на следующий, а Home и индексы — актуальные счётчики.

- `vault_ready` — структура и индексы созданы;
- `notes_written` — заметки прогона и аддона записаны;
- `diagnostics_logged` — диагностика есть для всех запускавшихся стадий;
- `errors_indexed` — ошибки попали в индекс;
- `links_resolve` — wiki-ссылки разрешаются.

Артефакт: `document.json`. Подробности: [obsidian.md](obsidian.md).

`document` не требует, чтобы предыдущие стадии были `passed`: её можно запустить и на упавшем прогоне, чтобы зафиксировать ошибку и диагностику до исправления. `waf run` использует это: если любая стадия падает, он сразу запускает `document`, чтобы сбой попал в vault, и только потом выходит с ошибкой. Для остальных стадий предпосылки обязательны.

## Артефакты и идемпотентность

```
runs/20261125-my-addon/
  run.json          # статус, гейты, решение
  spec.json         # замысел и must-have
  research.json
  analysis.json
  develop.json
  test.json
  version.json
  deploy.json
  verify.json
  document.json     # ссылки на заметки vault, счётчики, проверка ссылок
  dist/MyAddon-0.1.0.zip
```

- Повторный запуск стадии перезаписывает её артефакт и увеличивает `attempts`.
- `develop --force` пересоздаёт каталог; без `--force` непустой каталог не трогается.
- `version` не применяет ту же версию повторно (changelog не дублируется).
- `deploy` dry-run не пишет токены в артефакты (`util.redact`).

## Ошибки и восстановление

| Симптом | Причина | Действие |
|---|---|---|
| `Prerequisites not met` | предыдущая стадия не passed | пройти её или `--force` |
| `candidates_found FAIL` | слишком длинный query / нет ключей | `--query "короткий запрос"` или `--allow-empty` |
| `CF_API_TOKEN is not set` | dry-run без токена | это ожидаемо; для live задать токен |
| `spawn EPERM` | песочница запрещает процессы | использовать HTTPS-пути, внешние инструменты не обязательны |
| `already exists` при deploy | repo уже создан | `publishRepo` обновит существующий; тег 422 = уже есть |
| `first upload must be manual` | политика CurseForge | загрузить zip вручную, затем `--manual-upload-confirmed` |
| `document: links_resolve FAIL` | переименованы/удалены заметки vault | вернуть имя заметки или обновить `[[ссылки]]`, затем `waf document --all` |

## Что пайплайн **не** делает

- не пишет геймплейную логику за разработчика;
- не гарантирует, что аддон понравится игрокам;
- не обходит модерацию CurseForge;
- не заменяет тестирование в живой игре (secret values, боевые условия, аддоны-конфликты);
- не публикует в WoWInterface для Forever (packager это не поддерживает).
