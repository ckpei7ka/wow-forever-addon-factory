---
name: wow-forever-analysis
description: Analyze existing WoW addons found by research and decide adopt, extend, fork, or build for WoW Forever. Use after research, when comparing candidates, estimating requirement coverage, or recording a build override.
---

# Analyze candidates and choose a strategy

## Когда использовать

- Есть `research.json`, нужно решение.
- Кандидат «почти подходит», нужно понять, форкать или писать.
- Пользователь просит новое, несмотря на найденный аналог.

## Команды

```bash
node pipeline/cli.mjs analysis <run-id>
node pipeline/cli.mjs analysis <run-id> --build   # явный override
```

## Порог решения

| Условие | Решение |
|---|---|
| Forever + coverage ≥ 0.7 + не заброшен | `adopt` |
| Forever + coverage ≥ 0.35 | `extend` (PR/модуль) |
| coverage ≥ 0.5, или ≥ 0.3 при downloads > 50k | `fork` |
| иначе / явный `--build` | `build` |

Coverage — доля must-have, реально покрытых. Считай по функциям, а не по описанию.

## Процедура

1. Разбей must-have на проверяемые пункты.
2. Для каждого кандидата: покрытие, Forever, свежесть (<120 дней active, <400 stale), лицензия, зависимости, размер.
3. Запиши риски: несовместимая лицензия, отсутствие API, тяжёлые библиотеки, сломанный UI, отсутствие поддержки.
4. Для `fork`/`extend` укажи, что берём и что меняем; для `adopt` — как использовать.
5. Для `build` — rationale «почему не X» и что именно делаем.
6. Проверь `analysis.json`: decision, primary, coverage, rationale, risks, nextAction.

## Запрещено

- Завышать coverage без evidence.
- Игнорировать GPL/несовместимую лицензию при форке.
- Менять must-have под найденный аддон.
- Оставлять `decision: build` без объяснения, почему существующее не подходит.

## Выход

`analysis.json` с однозначным решением; handoff developer'у содержит must-have, ограничения и открытые вопросы.
