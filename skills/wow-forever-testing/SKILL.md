---
name: wow-forever-testing
description: "Independently test a WoW Forever addon: TOC 16001, Lua 5.1 hazards, XML, SavedVariables, secret values, packaging zip, and manual edge cases. Use before versioning or when a release gate fails."
---

# Test a WoW Forever addon

## Когда использовать

- Developer передал аддон.
- `waf test` упал, нужно разобрать finding.
- Перед версионированием/релизом.

## Команды

```bash
node pipeline/cli.mjs test <run-id>          # fallback audit + zip
node pipeline/cli.mjs test <run-id> --strict # warnings = fail
node pipeline/cli.mjs audit <run-id>
```

Если установлен `addon-auditor`, используется он; иначе fallback (`audit.mode = "fallback"`).

## Обязательные проверки

| Проверка | Провал |
|---|---|
| TOC `Interface: 16001` | аддон не загрузится на Forever |
| TOC перечисляет все Lua/XML | missing file |
| Lua 5.1 (luaparse) | синтаксис/запрещённые API |
| XML well-formed | UI не создастся |
| SavedVariables + `ADDON_LOADED` | настройки не сохранятся |
| `issecretvalue` перед арифметикой | ошибка в бою |
| Realm ID fallback | коллизии ключей |
| zip: один корень, TOC внутри | установка ломается |
| версия в TOC = версии релиза | CF отклоняет/путаница |

## Edge cases (ручной чек-лист)

- Первый запуск без SavedVariables.
- `/reload` и повторный вход.
- Смена персонажа/реалма.
- Вход в бой (secret values).
- Отключённый/включённый аддон.
- Конфликт с Blizzard UI (нет Lua-ошибок).

## Формат finding

```json
{"severity":"high","file":"Core.lua","line":42,"problem":"arithmetic on secret value","expected":"guard with issecretvalue"}
```

Без «улучшить качество» и без файлов без строки.

## Выход

`test.json`: `ok`, audit (mode/errors/warnings), package (zip/size/folder), checks, findings. PASS только при 0 errors; warnings осознаны и записаны.
