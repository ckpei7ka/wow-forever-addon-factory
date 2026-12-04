---
name: wow-forever-analysis
description: Проанализируй кандидатов, найденных research, и реши для WoW Forever — использовать существующий аддон, расширять PR, форкнуть или писать новый. Используй после research, когда нужно оценить покрытие требований, риски дублирования и зафиксировать решение adopt/extend/fork/build в analysis.json.
---

# Analysis: adopt / extend / fork / build

MCP-first: `waf_analyze` после прошедшего research. CLI fallback:
`waf analysis <run-id> [--build --reason "..."]`.

## 0. Предусловия

- `waf_run_status` → `stages.research.status === "passed"`;
  `coverage === "full"` (или пользователь явно разрешил partial).
- Прочитай `research.json`: кандидаты, `closest`, `duplicateRisk`,
  `supportsForever` у каждого.

## 1. Решение

| Решение | Когда | Что дальше |
|---|---|---|
| `adopt` | существующий аддон закрывает требование, Forever-совместим | код не пишем; прогон `blocked` |
| `extend` | почти закрывает, но нет 1–2 фич | PR/модуль к существующему |
| `fork` | хорошая база, но нужна своя логика/лицензия | форк с атрибуцией и лицензией |
| `build` | дублей нет, покрытие < порога | новый аддон |

Правило: `build` требует либо `duplicateRisk === "low"` и отсутствия близких
кандидатов, либо явного override.

## 2. Override

```json
{ "id": "<run-id>", "forceBuild": true, "reason": "Существующий аддон платный и не обновлялся с 2024; наша версия бесплатна и поддерживает TOC 16001" }
```

`forceBuild` без `reason` невалиден. Причина попадает в `run.json` и должна
объяснять, почему adopt/extend/fork не подходят.

## 3. Гейты analysis

Смотри `waf_run_status.stages.analysis.gates`:

- `decision` — одно из `adopt|extend|fork|build`;
- `duplicate_risk` — не `high` без override;
- `forever_evidence` — у выбранного/найденного аддона подтверждена поддержка
  Forever (TOC 16001) или явно записано, что её нет;
- `override_reason` — есть, если был override.

`status: "blocked"` — нормальный исход, если найден дубль. Не обходи:
переходи к использованию/PR/форку.

## 4. Что зафиксировать

- выбранное решение и почему именно оно;
- какие требования закрыты существующим кодом, какие придётся дописать;
- риски: лицензия, заброшенность, токсичность API, отсутствие Forever;
- если `build` — план файлов и 3–5 шагов реализации.

## Запреты

- Не выбирай `build`, потому что «проще написать своё».
- Не подгоняй порог риска под желаемый результат — он в `core/research.mjs`.
- Не начинай develop: это делает [wow-forever-addon-dev](../wow-forever-addon-dev/SKILL.md).

## Справочники

- [references/platform.md](references/platform.md) — платформа и правила.
- [references/tools.md](references/tools.md) — индекс MCP-инструментов.
- `docs/mcp-contract.json` — схемы аргументов.
