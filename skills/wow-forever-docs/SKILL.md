---
name: wow-forever-docs
description: "Maintain the WoW Forever addon factory Obsidian vault: write/refresh the document stage, keep one error note per gate with cause and fix, log per-stage diagnostics, and link runs, addons, releases and errors into one graph. Use after verify, when a run must be documented, when an existing project's vault must be rebuilt, or when a known error/symptom needs an answer."
---

# Document a WoW Forever run (Obsidian vault)

## Когда использовать

- Прогон дошёл до `verify` — нужно зафиксировать результат и опыт.
- Гейт падал и исправлен — запись должна остаться, чтобы не диагностировать заново.
- Обновилась фабрика/шаблоны — нужно пересобрать документацию существующих проектов.
- Нужно найти, почему такой симптом уже возникал.

## Команды

```bash
node pipeline/cli.mjs document <run-id>
node pipeline/cli.mjs document --all
node pipeline/cli.mjs document <run-id> --vault ./vault
node pipeline/cli.mjs knowledge "zip interface"
node pipeline/cli.mjs knowledge "audit_errors" --json --limit 5
```

`waf run <run-id>` включает `document` последней стадией (`--through document`). Если любая стадия падает, `waf run` сам запускает `document` и записывает сбой в vault, поэтому ошибку не нужно восстанавливать по памяти.
`waf document --all` проходит по всем прогонам и нужен после изменения контракта связей или публикации новой версии: старый релиз получает ссылку на следующий, Home и индексы — свежие счётчики.
MCP: `waf_document`, `waf_search_docs`.

## Что должно получиться

| Раздел | Проверка |
|---|---|
| `10-Runs/<id>.md` | стадии (последняя — `document passed`), решение, релиз, ошибки, таблица диагностик |
| `20-Addons/<AddonFolder>.md` | repo, CurseForge, все прогоны, релизы, диагностика, ошибки |
| `30-Errors/ERR-<stage>-<gate>.md` | причина, исправление, проверка, профилактика, «Связи», «Встречался в» с аддоном/релизом/диагностикой |
| `40-Diagnostics/<id>-<stage>.md` | `## Связи` (прогон, аддон, релиз, ошибки), гейты, команда, итог, история, «Не повторять» |
| `60-Releases/<AddonFolder>-<version>.md` | аддон, прогон, предыдущий/следующий релиз, ошибки, диагностика, GitHub/CF/zip, changelog |
| `Home.md`, `_*.md` | дашборд и индексы обновлены |

Гейты: `vault_ready`, `notes_written`, `diagnostics_logged`, `errors_indexed`, `links_resolve`.

## Правила

1. Одна ошибка — одна заметка; новый прогон дописывается в «Встречался в», а не создаёт вторую.
2. Vault — граф: релиз без ошибок/диагностики и диагностика без прогона считаются дефектом, а не «плоской» раскладкой.
3. Не редактировать блок `<!-- waf:start --> … <!-- waf:end -->` — только текст вокруг или `50-Patterns/`.
4. Новый гейт без записи в `ERROR_CATALOG` — дефект: добавить причину/исправление и прогнать `npm test`.
5. Не переименовывать сгенерированные заметки без обновления ссылок.
6. Перед повторной диагностикой — `waf knowledge`; `observed` значит «уже исправлено, не повторять без изменения артефактов», `open` — «падает сейчас».
7. После ручного переноса/переименования — `waf document --all` и проверка `links_resolve`.

## Критерий успеха

`waf document` PASS, `links_resolve` PASS, у каждого упавшего гейта есть объяснение, а из релиза и диагностики можно перейти к связанным ошибкам и прогону; следующий агент не повторяет уже пройденную диагностику.
