---
name: wow-forever-deploy
description: "Deploy a WoW Forever addon to GitHub and CurseForge: dry-run checks, Git Data API publish, tags/releases, first manual upload, live CurseForge upload, and post-deploy verification. Use when publishing or when a deploy gate fails."
---

# Deploy to GitHub and CurseForge

## Когда использовать

- Релиз готов, нужен GitHub repo/release.
- Нужно загрузить zip в CurseForge.
- `waf deploy`/`waf verify` упал.

## Команды

```bash
node pipeline/cli.mjs deploy <run-id> --owner <github> --curse-id <id>          # dry-run
node pipeline/cli.mjs deploy <run-id> --owner <github> --curse-id <id> --live   # после подтверждения
node pipeline/cli.mjs verify <run-id>
```

MCP: `waf_publish_github`, `waf_publish_curseforge`, `waf_deploy_stage` (`confirmLive: true` только с разрешения).

## GitHub

- Публикация через Git Data API: blobs → tree → commit → ref. Локальный `git push` не нужен.
- Нужен `GITHUB_TOKEN` с `repo` (или fine-grained: Contents + Administration).
- Dry-run без токена возвращает `ok` и `configured: false` — это не live-успех.
- Тег `v<version>` и release создаются после успешного push.

## CurseForge

1. Проект: World of Warcraft → Class Addons; ID из About Project.
2. Токен: authors.curseforge.com/#/settings/api-tokens → `CF_API_TOKEN`.
3. **Первый файл — вручную** в dashboard, тип Release; после модерации — автоматизация.
4. Forever: `gameVersionTypeId = 88568`, версия `1.60.1`; не путать с TOC `16001`.
5. Upload: `POST /api/projects/{id}/upload-file`, multipart `metadata` + `file`.
6. Проверь ответ `{"id": fileId}` и страницу проекта, а не только HTTP 200.

## Проверки перед live

- [ ] `test` и `version` PASS.
- [ ] zip: один корень, TOC 16001, версия совпадает.
- [ ] `GITHUB_TOKEN`, `CF_API_TOKEN`, project ID на месте.
- [ ] Первый файл CF уже загружен вручную.
- [ ] Пользователь явно подтвердил live.

## Откат

- GitHub: удалить release/тег, force-update ref на предыдущий commit.
- CurseForge: файл не удалить API — скрыть/пометить; загрузить исправленный с новым version.
- Записать, что именно сломалось, в `deploy.json`.

## Выход

`deploy.json` (github, curseforge, tag, release, manualUploadRequired, blockers) + `verify.json` PASS + URL/fileId для пользователя.
