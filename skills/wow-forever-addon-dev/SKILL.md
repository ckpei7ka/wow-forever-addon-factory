---
name: wow-forever-addon-dev
description: Develop a World of Warcraft Forever addon (client 1.60.1, TOC 16001, Lua 5.1, mainline API) using the wow-addon-factory template. Use when scaffolding, writing Lua/TOC/XML, adding SavedVariables or a settings UI, or fixing Forever-specific API issues.
---

# Develop a WoW Forever addon

## Когда использовать

- `analysis.decision` = build/extend/fork.
- Нужно создать аддон, добавить модуль, UI, команду, SavedVariables.
- Ошибка на Forever: secret values, пустой realm ID, API не найден.

## Команды

```bash
node pipeline/cli.mjs develop <run-id> --owner <github> --no-git-init
node pipeline/cli.mjs validate <run-id>
```

Шаблон: `templates/addon/` (TOC 16001, Core/Util/Config, .pkgmeta, CI).

## Каркас

```
AddonName/
  AddonName.toc          ## Interface: 16001, SavedVariables
  Core.lua               ns, defaults, ADDON_LOADED, PLAYER_LOGIN
  Util.lua               safe helpers
  Config.lua             Settings API с guard
  Modules/*.lua
  .pkgmeta
  README.md CHANGELOG.md LICENSE
```

## Правила Forever

- **Lua 5.1**: нет `goto`, `//`, битовых операторов; нет `loadstring`, `RunScript`, `require`, `io.*`, опасного `os.*`.
- **Secret values**: в бою числа могут быть «секретными». Перед арифметикой/сравнением — `issecretvalue(v)`; иначе показывай «—», не падай.
- **Realm ID** может быть пустым: ключи персонажа строй с fallback (`name-realm` или `name`).
- **Защищённые действия** — только secure-шаблоны; не вызывай `CastSpellByName` из своего кода.
- **SavedVariables**: defaults → `CopyTable`/merge → миграция; не перезаписывай чужие настройки.
- **UI**: modern Settings API с `pcall`/guard; не хукай Blizzard без необходимости.
- **TOC**: `## Interface: 16001`, `## Version: x.y.z`, файлы в правильном порядке.

## Процедура

1. Прочитай `analysis.json` и `spec.json`; выбери точки входа.
2. Собери namespace-таблицу, без глобалов.
3. Реализуй минимум must-have; не добавляй «на будущее».
4. Прогони `waf validate` и `waf test`; исправь свои ошибки.
5. Передай tester'у риски и что проверять.

## Запрещено

- Хардкодить `16001`/`1.60.1` в логике вместо `FOREVER`.
- Глотать ошибки `pcall` без debug-лога.
- Править гейты/тесты, чтобы скрыть баг.
- Коммитить библиотеки вместо `.pkgmeta` externals.

## Выход

Рабочий `addons/<Name>/`, `develop.json`, PASS на `toc/lua/xml/structure`; README объясняет установку и команды.
