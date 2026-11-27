# ADR 0003 — GitHub-публикация через Git Data API, без локального git push

**Статус:** принято (2026-11-25)

## Контекст

В песочнице DSH `child_process.spawn` запрещён (`spawn EPERM`). `git init/commit/push`, `uv`, внешний `addon-auditor` не запускаются. При этом пайплайн обязан публиковать аддон в отдельный GitHub-репозиторий и создавать тег/release.

## Решение

`core/github.mjs` публикует файлы через GitHub Git Data API: `POST /git/blobs` (base64) → `POST /git/trees` (с `base_tree` для инкремента) → `POST /git/commits` → `PATCH /git/refs/heads/<branch>`. Тег — `POST /git/refs` (`refs/tags/vX.Y.Z`), release — `POST /releases`. Локальный git используется только как best-effort для changelog/тега и деградирует без падения (`allowFailure`).

## Последствия

- + Работает в ограниченной песочнице и в CI без checkout.
- + Нет зависимости от git credential helper/Schannel.
- + Идемпотентность: существующий тег (422) не ломает деплой.
- − Нет подписи коммитов и `git log` для changelog (нужен fallback).
- − Большие репозитории → много blob-запросов; нужен `base_tree` и фильтр файлов.
- − Требуется токен с Contents: write; dry-run без токена не создаёт repo.

## Альтернативы

- `git push` через HTTPS с PAT — отклонено: spawn запрещён.
- GitHub Actions как единственный путь публикации — отклонено: пользователь хочет локальный dry-run и немедленный результат.
