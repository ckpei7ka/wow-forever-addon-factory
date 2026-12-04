---
name: wow-forever-deploy
description: Опубликуй аддон World of Warcraft: Forever в GitHub и CurseForge — dry-run проверки, Git Data API, теги и релизы, ручная первая загрузка CurseForge, live-upload только после подтверждения человека и пост-проверка. Используй, когда тесты и версия прошли, а также при разборе упавшего deploy-гейта.
---

# Deploy: GitHub + CurseForge

MCP-first: `waf_deploy_stage` (общая стадия), `waf_publish_github`,
`waf_publish_curseforge`. CLI fallback: `waf deploy <run-id> [--live]`.

## 0. Предусловия

- `waf_run_status` → `stages.version.status === "passed"`, `deploy` ещё не `passed`.
- `waf_test` пересобрал zip на текущей версии; знаешь `zipPath`.
- Репозиторий аддона: `waf_run_status.addon.repo` (например `ckpei7ka/writcrateprofit`).
- Токены только из env: `GITHUB_TOKEN`, `CF_API_TOKEN`, `WAGO_API_TOKEN`.
  Значения не печатать и не коммитить `.env`.

## 1. Dry-run (всегда сначала)

```json
{ "id": "<run-id>", "owner": null, "repo": null, "curseId": null, "tag": null, "live": false }
```

`waf_deploy_stage` в dry-run проверяет наличие zip, GitHub-доступность и
CurseForge-метаданные, но ничего не публикует. Гейты: `zip`, `github`,
`curseforge`, `tag`, `live_confirmed`.

## 2. GitHub

Dry-run:

```json
{ "dir": "addons/<Name>", "owner": "ckpei7ka", "name": "<repo>", "description": "...", "private": false, "dryRun": true }
```

Live — только после явного подтверждения пользователя:

```json
{ "dir": "addons/<Name>", "owner": "ckpei7ka", "name": "<repo>", "description": "...", "private": false, "dryRun": false }
```

Публикация идёт через Git Data API по HTTPS (без `git push`), поэтому работает и
в песочнице. Тег и релиз ставит стадия deploy (`tag`).

## 3. CurseForge

1. **Первая загрузка проекта — вручную** на curseforge.com; в пайплайне:
   `firstUploadManual: true`, затем после загрузки `manualUploadConfirmed: true`.
2. Дальше upload можно автоматизировать:

```json
{ "projectId": "123456", "zipPath": "dist/<Name>-x.y.z.zip", "dryRun": false, "confirmLive": true, "changelog": "...", "releaseType": "release" }
```

`dryRun: false` без `confirmLive: true` инструмент отклоняет. Без токена —
только dry-run; не пытайся «обойти» отсутствие ключа.

## 4. Verify

`waf_verify` проверяет zip (наличие, `Interface: 16001`, установочный layout) и
состояние GitHub/CurseForge. Гейты: `zip_present`, `zip_interface`,
`zip_installable`, `github_reachable`, `curseforge_tracked`. Для live-деплоя
все должны быть PASS.

## 5. Что зафиксировать

- URL репозитория и тега/релиза;
- CurseForge project URL и id файла;
- sha256 загруженного zip;
- кто именно подтвердил live-действие (пользователь) и когда.

## Запреты

- **Никогда** `live: true`/`confirmLive: true` без явного подтверждения человека в
  этом диалоге.
- Не публикуй zip, не прошедший `waf_test` и `waf_verify`.
- Не коммить токены, `.env`, `dist/` с секретами.
- Не аппруви сам свой деплой (один owner на стадию).

## Справочники

- [references/platform.md](references/platform.md) — платформа и правила.
- [references/tools.md](references/tools.md) — индекс MCP-инструментов.
- `docs/curseforge.md`, `docs/github-actions.md` — ограничения площадок.
