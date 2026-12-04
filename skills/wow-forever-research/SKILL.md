---
name: wow-forever-research
description: Исследуй существующие аддоны World of Warcraft перед созданием нового: поиск по CurseForge, GitHub и каталогам Forever, duplicateRisk, покрытие источников и Forever-признаки. Используй в начале забега, когда нужно проверить, не существует ли уже такой аддон, и доказать, что новый писать оправдано.
---

# Research: не пиши то, что уже есть

MCP-first: `waf_check_duplicate` (preflight без прогона) и `waf_research`
(стадия прогона). CLI fallback: `waf check-duplicate ...`, `waf research <id>`.

## 0. Предусловия

- `wow_forever_platform` — чтобы не искать «под 1.12 Classic».
- Для стадии: `waf_run_status` → `id` прогона со `status: "intake"`/`passed`.

## 1. Preflight (быстро, до создания прогона)

```json
{ "name": "WritCrateProfit", "description": "Shows darkmoon crate profit", "mustHave": ["crate prices"] }
```

`waf_check_duplicate` возвращает:

- `duplicateRisk`: `high` (похоже, уже существует), `medium`, `low`;
- `coverage`: `full` или `partial`;
- `closest`: ближайшие кандидаты с `supportsForever`, `score`, `risk`;
- `stopRecommended: true` — строить нельзя, используй/PR/форк.

**Если `coverage: "partial"` — это не доказательство уникальности.**
Причины: нет `CURSEFORGE_API_KEY`, источник недоступен. Проверь вручную:
CurseForge search, GitHub search, wowforeveraddons.com, форумы. Зафиксируй
ссылку на каждый проверенный источник в ответе пользователю.

## 2. Стадия research

```json
{ "id": "<run-id>", "query": null, "allowEmpty": false, "allowPartial": false }
```

Гейты (смотри `waf_run_status.stages.research.gates`):

| Гейт | Что значит |
|---|---|
| `sources_attempted` | все источники опрошены (упавшие перечислены) |
| `coverage_complete` | `coverage === "full"` или явно разрешён partial |
| `candidates_found` | есть кандидаты (или `allowEmpty` с причиной) |
| `forever_classified` | у кандидатов определён `supportsForever` |
| `duplicate_screened` | итоговая рекомендация STOP/maybe/build |

`status: "blocked"` с `stopReason: "Research coverage is partial..."` — это
работающий гейт, а не сбой. Пути:

1. Добавить `CURSEFORGE_API_KEY` в `.env` (только с разрешения пользователя) и
   повторить стадию.
2. Осознанно разрешить partial: `allowPartial: true` — только если пользователь
   согласился, что часть источников проверена вручную.

Никогда не передавай `allowPartial: true` молча «чтобы прошло».

## 3. Если найден похожий аддон

- `high` + существующий Forever-совместимый аддон → предложи использовать его
  (не писать код) или форк с лицензией; прогон останови.
- `high`, но Forever-совместимость неясна → проверь TOC (`Interface: 16001`) и
  дату обновления, зафиксируй вывод.
- `medium` → вынеси в ответ как риск; решение принимает
  [wow-forever-analysis](../wow-forever-analysis/SKILL.md).

## 4. Что зафиксировать в ответе

- запросы, которые реально ушли (`queries`), и сколько страниц каталога
  просмотрено;
- какие источники упали и почему;
- ближайшие 3–5 кандидатов: имя, URL, `supportsForever`, `risk`;
- вывод: STOP / проверить вручную / строить оправдано.

## Запреты

- Не выдавай `duplicateRisk: low` при `coverage: partial` за доказательство.
- Не пропускай research через `force` — только `allowPartial` с согласия.
- Не хардкодь статьи, которых нет в `FOREVER.docs` — источник должен быть
  проверяемым.

## Справочники

- [references/platform.md](references/platform.md) — платформа и правила.
- [references/tools.md](references/tools.md) — индекс MCP-инструментов.
- `waf_search_docs`/`waf knowledge "<симптом>"` — прошлые ошибки и заметки vault.
