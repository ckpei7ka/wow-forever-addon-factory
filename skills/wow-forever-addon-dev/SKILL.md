---
name: wow-forever-addon-dev
description: Разработай или измени аддон для World of Warcraft: Forever (клиент 1.60.1, TOC 16001, Lua 5.1) через MCP-инструменты wow-addon-factory: создай прогон, пройди research/analysis гейты, сгенерируй шаблон, реализуй Lua/TOC/XML, SavedVariables и настройки. Используй, когда нужно написать код аддона, а не только спланировать, протестировать или опубликовать его.
---

# Разработка аддона WoW Forever

MCP-first: действия выполняются инструментами `mcp__wow_addon_factory__*`.
CLI `node pipeline/cli.mjs ...` — только fallback, когда MCP-сервер недоступен;
команды дублируют те же стадии и гейты.

## 0. Предусловия

1. `waf_skills_check` → `ok: true`. При `drifted`/`missing` не следуй устаревшей
   копии скилла: попроси выполнить `waf skills install --force` (или сделай это сам,
   если пользователь разрешил запись в `~/.dsh/skills`).
2. `wow_forever_platform` → возьми `platform` и `rules`. Не хардкодь `16001`,
   `1.60.1`, `_forever_`, `WOW_PROJECT_CAMELOT` — они приходят из ответа.
   Справочник: [references/platform.md](references/platform.md).
3. Есть прогон: `waf_run_status` (`id`). Нет — `waf_init_run` с `name`,
   `description`, `mustHave` (1–5 критериев) и получи `id`.

## 1. Код без пройденных гейтов не пишется

`develop` разрешён, только если в `waf_run_status`:

- `research.status === "passed"`, `analysis.status === "passed"`;
- нет `status: "blocked"` на всём прогоне.

Если research/analysis в другом состоянии — сначала
[wow-forever-research](../wow-forever-research/SKILL.md) и
[wow-forever-analysis](../wow-forever-analysis/SKILL.md). Не обходи гейт:
`force`/`build` без причины запрещены (AGENTS.md).

## 2. Сгенерируй основу

```json
{ "id": "<run-id>", "source": null, "gitInit": false, "author": null }
```

`waf_develop` создаёт `addons/<Name>/` из `templates/addon/` и сразу валидирует
TOC, Lua 5.1 и XML. Если аддон уже существует, повторный вызов без `force`
безопасно падает — это ожидаемо.

## 3. Реализация в `addons/<Name>/`

| Файл | Назначение |
|---|---|
| `<Name>.toc` | `## Interface: 16001`, `## Version: x.y.z`, `## SavedVariables`, список файлов |
| `Core.lua` | инициализация, события, SavedVariables |
| `Options.lua` | панель настроек (опционально) |
| `Bindings.xml` / `.xml` | только если действительно нужны шаблоны |

Требования:

- **Lua 5.1**: нет `goto`, `//`, битовых операторов; нет `loadstring`,
  `RunScript`, `require`, `io.*`, опасного `os.*`.
- **Secret values**: не сравнивай, не складывай и не конкатенируй значения,
  которые могут быть secret (`issecretvalue`), передавай их прямо в API вывода.
- **Realm ID** может быть пустым — не строй уникальные ключи без fallback.
- **SavedVariables**: объяви в TOC, инициализируй на `ADDON_LOADED`, не храни
  фреймы и функции.
- **Защищённые действия** — только через secure-шаблоны, не в бою.
- Не добавляй Retail-only API; аддон должен загружаться на Forever.

Пиши маленькими проверяемыми изменениями: после каждой пачки правок — валидация.

## 4. Проверка по ходу

- `waf_validate` (`dir: addons/<Name>`) — TOC/Lua/XML, без записи.
- `waf_audit` — 87 правил, если установлен `addon-auditor`, иначе fallback.
- `npm test` в репозитории — тесты фабрики, не аддона.

## 5. Завершение

Готово, когда `waf_validate.ok === true`, `waf_audit.ok === true`, а в
`waf_run_status` стадия `develop` — `passed`. Дальше
[wow-forever-testing](../wow-forever-testing/SKILL.md).

## Запреты

- Не запускай `develop` при `blocked`/`partial` research.
- Не подгоняй код под тест: тест фабрики проверяет контракт, а не твой аддон.
- Не логируй токены и содержимое `.env`.
- Не правь `run.json` руками — только инструментами стадий.

## Справочники

- [references/platform.md](references/platform.md) — платформа и правила (генерируется).
- [references/tools.md](references/tools.md) — индекс MCP-инструментов (генерируется).
- `docs/mcp-contract.json` — точные JSON-схемы аргументов.
