---
name: wow-forever-release
description: Подготовь релиз аддона World of Warcraft: Forever — semver bump, синхронизация ## Version во всех TOC, changelog, аннотированный git-тег и пересборка zip. Используй после прошедших тестов и перед деплоем, когда нужно зафиксировать версию и артефакты.
---

# Release: версия, changelog, тег

MCP-first: `waf_bump_version` (ручной bump) или `waf_version_stage` (стадия с
гейтами). CLI fallback: `waf version <run-id> --bump patch --tag`.

## 0. Предусловия

- `waf_run_status` → `stages.test.status === "passed"`.
- Аддон в `addons/<Name>/`, zip в `dist/` собран на этой версии.
- Пользователь подтвердил тип бампа (patch/minor/major), если не очевидно.

## 1. Ручной bump (без стадии)

```json
{ "dir": "addons/<Name>", "bump": "minor", "notes": "Добавлен фильтр по классу", "set": null }
```

`waf_bump_version`:

- обновляет `## Version` в каждом TOC;
- вставляет запись в `CHANGELOG.md` (notes обязателен для содержательной записи);
- возвращает `{ from, to, tocFiles, changelog }`.

Используй `set: "x.y.z"` только когда нужна точная версия (hotfix), иначе
`bump`.

## 2. Стадия version (рекомендуется)

```json
{ "id": "<run-id>", "bump": "minor", "set": null, "tag": true, "notes": "..." }
```

Гейты: `semver`, `toc_updated` (все TOC на новой версии), `changelog`,
`tag` (если `tag: true`). Артефакт — `version.json`.

Тег ставится только с согласия пользователя: `git tag -a vX.Y.Z`. Если репозиторий
не git или тег уже существует — гейт `tag` покажет это; не перезаписывай чужой тег.

## 3. Пересборка артефакта

После bump обязательно пересобери zip (`waf_test` или `waf_package`), иначе
GitHub/CurseForge получат архив со старой версией. Сверь:

- `zipPath` и `sha256` из ответа;
- версию внутри zip (`waf_verify` читает TOC из архива).

## 4. Что зафиксировать

- от какой версии к какой и почему (breaking/minor/patch);
- changelog-запись (одна строка на изменение, без «misc fixes»);
- путь и sha256 итогового zip;
- имя тега и коммит.

## Запреты

- Не поднимай версию без прошедшего `test` — это гейт, а не формальность.
- Не подписывай релиз своего же кода, если в команде есть отдельный
  release-manager.
- Не публикуй вручную мимо пайплайна: deploy идёт через
  [wow-forever-deploy](../wow-forever-deploy/SKILL.md).

## Справочники

- [references/platform.md](references/platform.md) — платформа и правила.
- [references/tools.md](references/tools.md) — индекс MCP-инструментов.
- `docs/mcp-contract.json` — схемы аргументов.
