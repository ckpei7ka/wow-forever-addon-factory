# AGENTS.md — правила для агентов в этом репозитории

## Что это

`wow-addon-factory` — фабрика аддонов для **World of Warcraft: Forever** (клиент 1.60.1, TOC `## Interface: 16001`, Lua 5.1, mainline API).
Пайплайн: `intake -> research -> analysis -> develop -> test -> version -> deploy -> verify -> document`.

## Жёсткие правила

1. **Research-first.** Не начинай `develop`, пока `research` и `analysis` не `passed`. Исключение — явный `--force`, причина фиксируется в `run.json`.
2. **Не пиши то, что уже есть.** `analysis.decision`:
   - `adopt` — использовать существующий аддон, код не писать;
   - `extend` — PR/модуль к существующему;
   - `fork` — форк с сохранением лицензии и атрибуции;
   - `build` — новый аддон (или явный override `--build --reason "почему"`).
   При `adopt`/`extend`/`fork` или `duplicateRisk = high` пайплайн **останавливается** (`blocked`), `develop` не создаёт файлы. Не обходить остановку: сначала `waf_check_duplicate`/`waf analysis`, затем использовать, PR или форк. Override `--build` без `--reason` невалиден. Неполная проверка дублей (`coverage: partial` — нет `CURSEFORGE_API_KEY` или источник недоступен) тоже останавливает research; `--allow-partial` — только осознанное решение пользователя.
3. **Гейты — источник истины.** «Я проверил» не заменяет `PASS` в `run.json`. Запускай `waf test`/`waf audit`, не доверяй отчёту другого агента.
4. **Live только с человеком.** `waf deploy --live` / MCP `confirmLive: true` — только после явного подтверждения пользователя. По умолчанию dry-run.
5. **Первый файл CurseForge — вручную.** Не пытайся обойти: `--first-upload-manual`, затем `--manual-upload-confirmed`.
6. **Секреты не логировать.** Токены только из env: `GITHUB_TOKEN`, `CF_API_TOKEN`, `WAGO_API_TOKEN`, `CURSEFORGE_API_KEY`. Не коммить `.env`.
7. **Один owner на стадию.** Tester не правит код; developer не подписывает свой релиз; deployer не аппрувит свой деплой.
8. **Не хардкодь платформу.** `16001`, `1.60.1`, `88568`, `_forever_` берутся из `core/forever.mjs`/`FOREVER`, а не копипастятся в промпты.

## Команды

```bash
npm install
node pipeline/cli.mjs init <slug> --name "Title" --description "..." --must-have "..."
node pipeline/cli.mjs run <run-id>                 # все стадии, dry-run deploy
node pipeline/cli.mjs next <run-id>
node pipeline/cli.mjs status <run-id>
node pipeline/cli.mjs test <run-id> [--strict]
node pipeline/cli.mjs deploy <run-id> --owner <gh> --curse-id <id> [--live]
node pipeline/cli.mjs verify <run-id>
node pipeline/cli.mjs document <run-id> [--vault ./vault]
node pipeline/cli.mjs document --all               # пересобрать vault существующих проектов
node pipeline/cli.mjs knowledge "<симптом>" [--limit 20] [--json]
node pipeline/cli.mjs doctor
node pipeline/cli.mjs skills list|check|install [--force] [--json]
node pipeline/cli.mjs eval --list|check [--json]
node pipeline/cli.mjs eval <skill> --responses <file.json>
node pipeline/cli.mjs docs sync|check [--json]
npm test
npm run agents -- matrix        # модели ролей и fallback
```

MCP: сервер `mcp-server/server.mjs`, инструменты `mcp__wow_addon_factory__*` (только в новой сессии DSH). Схемы, `title` и `annotations` — единый источник; `docs/mcp-tools.md` и `docs/mcp-contract.json` генерируются `waf docs sync` и проверяются `waf docs check`. После правки тулов или `skills/` запускайте `npm test` и `node pipeline/cli.mjs docs check`; текст скилла, скопированный в `$DSH_HOME/skills`, проверяется `waf skills check` (дрейф чинится `waf skills install --force`).

## Где что лежит

| Путь | Назначение |
|---|---|
| `core/` | детерминированное ядро; менять только с тестами |
| `pipeline/stages.mjs` | стадии и гейты; единый вход для CLI/MCP |
| `mcp-server/server.mjs` | MCP-схемы и вызовы стадий |
| `templates/addon/` | шаблон нового аддона |
| `addons/<Name>/` | исходники аддона (будущий отдельный repo) |
| `runs/<id>/` | состояние прогона и артефакты |
| `vault/` | Obsidian-база знаний: ошибки по гейтам, диагностика, прогоны, аддоны и релизы, связанные wiki-ссылками (генерирует `waf document`, пересборка — `waf document --all`) |
| `docs/` | платформа, пайплайн, релиз, ADR |
| `skills/` | пошаговые инструкции для агентов |
| `agents/` | роли и handoff |

## Платформенные ограничения

- **Lua 5.1**: нет `goto`, `//`, битовых операторов; нет `loadstring`, `RunScript`, `require`, `io.*`, опасного `os.*`.
- **Secret values**: в бою часть чисел нельзя сравнивать/складывать; проверяй `issecretvalue`, UI должен переживать `nil`.
- **Realm ID** может быть пустым; не строить уникальные ключи без fallback.
- **Защищённые действия** — только через secure-шаблоны.
- **Установка**: `World of Warcraft\_forever_\Interface\AddOns\<Addon>`.

## Внешние инструменты (опционально)

- `addon-auditor` — Python, 87 правил; ставится `pip install "addon-auditor[mcp]"` или `uv tool install`; при отсутствии используется fallback-аудит (`test.json.audit.mode = "fallback"`).
- `luacheck` — advisory в CI, не гейт.
- Git — нужен только для локального changelog/тега; GitHub-публикация идёт через Git Data API (HTTPS). Встроенный в песочницу `git` (niugit) собран только с schannel и падает на TLS к GitHub (`SEC_E_NO_CREDENTIALS`); для fetch/push берите системный `"/c/Program Files/Git/cmd/git.exe"` с `-c http.sslBackend=openssl` и разовым `http.extraHeader` (токен не пишется в конфиг) — см. [docs/mcp-publishing.md](docs/mcp-publishing.md#примечание-окружения-git-к-github-из-dsh-песочницы).

В песочнице DSH `child_process.spawn` запрещён (`spawn EPERM`): не пытайся чинить это установкой git/uv; используй HTTPS-пути и fallback-аудит.

## Definition of Done для аддона

- [ ] `waf test` PASS: audit errors = 0, zip с одним корнем, TOC `Interface: 16001`.
- [ ] `waf version` PASS: semver, `## Version` обновлён, changelog не пустой.
- [ ] `waf deploy` dry-run PASS; live — только по подтверждению.
- [ ] `waf verify` PASS: zip installable, GitHub/CF состояние видно.
- [ ] `waf document` PASS: vault — связный граф (релиз ↔ прогон ↔ ошибки ↔ диагностика ↔ аддон), каждый упавший гейт имеет заметку `ERR-*`, `links_resolve` PASS; для существующих прогонов — `waf document --all`.
- [ ] README аддона объясняет, что он делает и как установить.
- [ ] Лицензия и атрибуция (для форка) на месте.

## Стиль работы

- Сначала прочитай `run.json`, `analysis.json` и `waf next`; не перечитывай весь репозиторий.
- Пиши маленькие проверяемые изменения; после правок ядра — `npm test`.
- Не оставляй «временные» обходы гейтов; если гейт неверен — исправь гейт и тест, а не обходи.
- Отвечай пользователю по-русски; код, имена и команды — по-английски.
