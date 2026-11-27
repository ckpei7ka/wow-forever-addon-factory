---
name: wow-forever-research
description: Research existing World of Warcraft addons for WoW Forever compatibility before building anything. Use at the start of an addon run, when checking whether an addon already exists, or when verifying Forever support (TOC 16001, client 1.60.1, _forever_).
---

# Research existing addons for WoW Forever

## Когда использовать

- Новый запрос на аддон: сначала доказать, что аналога нет.
- Нужно проверить, работает ли найденный аддон на Forever.
- Research-стадия прогона `waf`.

## Команды

```bash
node pipeline/cli.mjs research <run-id> --query "cooldown timer"
node pipeline/cli.mjs research <run-id> --query "..." --json
```

Прямые источники (для ручной проверки):

- `https://wowforeveraddons.com/best` — курируемый список Forever.
- `https://azeroth.wiki/forever/addons` — каталог (18 страниц).
- `https://www.curseforge.com/wow/search?page=1&pageSize=20&sortBy=relevancy&class=addons&version=1.60.1` — фильтр версии.
- GitHub: `q="<term> (wow OR warcraft) addon"`.

## Процедура

1. Сформулируй 2–3 запроса: прямой термин, синоним, категория.
2. Запусти `waf research`; если 0 — расширь запрос, не выдумывай кандидатов.
3. Для каждого кандидата зафиксируй:
   - URL и источник;
   - `forever`: TOC `## Interface: 16001`, `_Camelot.toc`, сборка 1.60.1, папка `_forever_`;
   - дату обновления, downloads, лицензию;
   - evidence одной строкой (например, «TOC 16001 в релизе 2.4.1»).
4. Не ставь `forever: true` по названию/описанию — только по TOC/сборке/явному упоминанию.
5. Отдай `research.json` analyst'у. Решение adopt/extend/fork/build — не здесь.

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
