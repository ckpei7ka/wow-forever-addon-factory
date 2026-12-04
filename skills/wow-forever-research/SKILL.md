---
name: wow-forever-research
description: Research existing World of Warcraft addons for WoW Forever compatibility before building anything, and hard-stop when a similar addon already exists. Use at the start of an addon run, before creating a run, when checking whether an addon already exists (duplicate preflight), or when verifying Forever support (TOC 16001, client 1.60.1, _forever_).
---

# Research existing addons for WoW Forever

## Когда использовать

- Новый запрос на аддон: сначала доказать, что аналога нет.
- Нужно проверить, работает ли найденный аддон на Forever.
- Research-стадия прогона `waf`.

## Команды

```bash
# preflight до создания прогона: ничего не пишет
node pipeline/cli.mjs check-duplicate --name "Writ & Crate Profit" --description "..." --must-have "..."

# стадия прогона
node pipeline/cli.mjs research <run-id> [--query "..."] [--allow-empty] [--allow-partial]
```

Прямые источники (для ручной проверки):

- `https://wowforeveraddons.com/best` — курируемый список Forever.
- `https://azeroth.wiki/forever/addons` — каталог (18 страниц).
- `https://www.curseforge.com/wow/search?page=1&pageSize=20&sortBy=relevancy&class=addons&version=1.60.1` — фильтр версии.
- GitHub: `q="<term> (wow OR warcraft) addon"`.

## Процедура

1. Сначала `check-duplicate` (или MCP `waf_check_duplicate`) по имени и 2–3 must-have. Это не создаёт прогон.
2. Если `duplicateRisk: high` — **остановись**: покажи пользователю ближайший аддон, URL и вариант adopt/extend/fork. Не запускай `init`.
3. Если риск низкий — `waf research` сам строит короткие запросы из имени (camelCase разбивается) и must-have. Не передавай длинное описание в `--query`.
4. Для каждого кандидата зафиксируй:
   - URL и источник;
   - `forever`: TOC `## Interface: 16001`, `_Camelot.toc`, сборка 1.60.1, папка `_forever_`;
   - дату обновления, downloads, лицензию;
   - evidence одной строкой (например, «TOC 16001 в релизе 2.4.1»).
5. Не ставь `forever: true` по названию/описанию — только по TOC/сборке/явному упоминанию.
6. Отдай `research.json` analyst'у. Решение adopt/extend/fork/build — не здесь.

## Остановка и покрытие

- `research.json.duplicateRisk` ∈ `high|medium|low`, `stopRecommended`, `closest[]`.
- При `high` стадия пишет `STOP RECOMMENDED`, `analysis` ставит `blocked`, `develop` ничего не создаёт.
- Без `CURSEFORGE_API_KEY` поиск CF недоступен: `coverage: partial`. Это **не** доказательство уникальности. По умолчанию `coverage_complete` не проходит и research **останавливает пайплайн**; `--allow-partial` — осознанное согласие на неполную проверку, о нём нужно сказать пользователю.
- Отклонённый `GITHUB_TOKEN` не блокирует поиск: GitHub опрашивается анонимно (лимит ниже). Если и анонимный запрос не прошёл — источник `blocked`, coverage снова partial.
- `--allow-empty` фиксирует честный gap, но не отменяет проверку дублей.

## Forever evidence

| Признак | Сильный? |
|---|---|
| `## Interface: 16001` | да |
| `## Interface-Camelot: 16001` / `_Camelot.toc` | да |
| Релиз с game version 1.60.1 на CurseForge | да |
| Упоминание Forever в описании | слабый, проверить TOC |
| «Classic addon» без 16001 | нет |

## Выход

`runs/<id>/research.json` + короткий вывод: сколько кандидатов, какие ближайшие, чего не хватает. При пустом результате — список запросов и источников, а не «ничего не найдено».
