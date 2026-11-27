---
name: wow-forever-release
description: "Version and release a WoW Forever addon: semver bump, TOC version sync, changelog, annotated tag, GitHub release, and CurseForge packaging prep. Use after tests pass and before deploy."
---

# Version and release a WoW Forever addon

## Когда использовать

- `test` PASS, нужен релиз.
- Нужно поднять версию/changelog/тег.
- Готовим GitHub release и zip для CurseForge.

## Команды

```bash
node pipeline/cli.mjs version <run-id> --bump patch
node pipeline/cli.mjs version <run-id> --set 1.2.0
```

## Semver

| Изменение | Bump |
|---|---|
| bugfix, совместимость | patch |
| новая функция | minor |
| breaking (SavedVariables/API) | major |

## Процедура

1. Убедись, что `test` PASS и рабочее дерево чистое (если git доступен).
2. Выбери bump; обнови `## Version` во всех TOC.
3. Changelog: сгруппируй feat/fix/perf/docs; пустой changelog — FAIL.
4. Поставь annotated tag `v<version>` (message = версия).
5. Создай GitHub release; приложи zip или ссылку.
6. Первый файл CurseForge — вручную (Release type), не автоматически.

## Проверки

- Версия одинакова в TOC, changelog, теге, release.
- Zip собирается из тега, один корневой каталог, `Interface: 16001`.
- `.pkgmeta` не тащит `.git`, `dist`, логи.
- Лицензия и атрибуция на месте.

## Запрещено

- Релизить без PASS-теста.
- Менять версию без changelog.
- Использовать `latest`/`beta` вместо semver.
- Пушить тег при незакоммиченных изменениях.

## Выход

`version.json`: from/to, bump, tocFiles, changelog, tag; тег и release указывают на один commit.
