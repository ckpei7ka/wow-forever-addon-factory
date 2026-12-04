---
name: wow-forever-testing
description: Независимо проверь аддон World of Warcraft: Forever перед версией и релизом — TOC 16001, Lua 5.1-опасности, XML, SavedVariables, secret values, zip с одним корнем и fallback-аудит. Используй после develop или когда падает гейт test/audit, не доверяя отчёту разработчика.
---

# Testing: гейты вместо «я проверил»

MCP-first: `waf_validate` → `waf_audit` → `waf_test`. CLI fallback:
`waf test <run-id> [--strict]`.

## 0. Предусловия

- `waf_run_status` → `stages.develop.status === "passed"`.
- Аддон лежит в `addons/<Name>/` (или `dir` из `waf_run_status`).
- Тестировщик не правит код — только отчёт и повторный прогон. Если нужен фикс,
  верни задачу разработчику с точным файлом/строкой.

## 1. Быстрые проверки без записи

```json
{ "dir": "addons/<Name>" }
```

`waf_validate` проверяет:

- TOC: `## Interface: 16001` (или `Interface-Camelot`), `## Version`, объявленные
  файлы существуют, `## SavedVariables` корректны;
- Lua: синтаксис Lua 5.1 (luaparse), запрещённые конструкции;
- XML: well-formed.

`waf_audit` — 87 правил addon-auditor (если установлен) или встроенный fallback;
`mode` в ответе говорит, какой аудит реально отработал.

## 2. Стадия test

```json
{ "id": "<run-id>", "strict": false }
```

Что происходит: audit + упаковка zip + проверка, что в zip один корневой каталог
и TOC внутри содержит `Interface: 16001`. Артефакт: `test.json`, zip в `dist/`.

Гейты: `audit_errors`, `audit_warnings` (при `strict: true`), `package_build`,
`zip_toc`, `zip_interface`, `zip_layout` (ровно один корневой каталог).

## 3. Что проверить руками (не всё автоматизируется)

- загрузка аддона в игре с `_forever_/Interface/AddOns/`;
- SavedVariables создаются на первом входе и переживают `/reload`;
- настройки открываются на Forever и не падают на Retail (аддон должен грузиться
  там);
- secret values: UI не сравнивает/не конкатенирует их;
- пустой realm: сохранённые данные не теряются;
- защищённые действия не в бою.

Фиксируй шаги и результат в `notes`, но не выдавай это за гейт: источник истины —
`run.json`.

## 4. Провал гейта

1. Прочитай `test.json.errors` — там `rule`, `file`, `line`, `message`.
2. Передай разработчику: файл, строка, правило, ожидаемое поведение.
3. После фикса повтори `waf_test`; не принимай «старый zip тоже сойдёт».

## Запреты

- Не подписывай свой же код (один owner на стадию).
- Не отключай `strict`, чтобы пройти, — это решение пользователя.
- Не публикуй zip, не прошедший `waf_test`/`waf_verify`.

## Справочники

- [references/platform.md](references/platform.md) — платформа и правила.
- [references/tools.md](references/tools.md) — индекс MCP-инструментов.
- `docs/mcp-contract.json` — схемы аргументов.
