---
name: wow-forever-analysis
description: Analyze existing WoW addons found by research and decide adopt, extend, fork, or build for WoW Forever, hard-stopping the pipeline when a similar addon already exists. Use after research, when comparing candidates, estimating requirement coverage, when analysis is blocked, or when recording a reasoned build override.
---

# Analyze candidates and choose a strategy

## Когда использовать

- Есть `research.json`, нужно решение.
- Кандидат «почти подходит», нужно понять, форкать или писать.
- Пользователь просит новое, несмотря на найденный аналог.

## Команды

```bash
node pipeline/cli.mjs analysis <run-id>
node pipeline/cli.mjs analysis <run-id> --build --reason "почему это не дубль"   # явный override
```

## Порог решения

| Условие | Решение |
|---|---|
| Forever + coverage ≥ 0.7 + не заброшен | `adopt` |
| Forever + coverage ≥ 0.35 | `extend` (PR/модуль) |
| coverage ≥ 0.5, или ≥ 0.3 при downloads > 50k | `fork` |
| иначе | `build` |

Coverage — доля must-have, реально покрытых. Считай по функциям, а не по описанию.

## Жёсткая остановка

- `adopt`/`extend`/`fork` → `blocked`, `no_existing_addon` FAIL, develop ничего не создаёт.
- `duplicateRisk: high` без валидного override → тоже `blocked`.
- `--build` без `--reason` → override невалиден, пайплайн стоит. С причиной — решение `build` разрешено и записано в `analysis.json.override`.
- `blocked` — это не `failed`: исправлять нечего, нужно принять продуктовое решение (взять/PR/форк или обосновать новое).
- Не перезапускай `analysis` с `--build` «чтобы прошло»: причина должна быть настоящей и понятной пользователю.

## Процедура

1. Разбей must-have на проверяемые пункты.
2. Сверь `research.json.duplicateRisk` и `closest`: имя весит больше, чем prose-описание must-have.
3. Для каждого кандидата: покрытие, Forever, свежесть (<120 дней active, <400 stale), лицензия, зависимости, размер.
4. Запиши риски: несовместимая лицензия, отсутствие API, тяжёлые библиотеки, сломанный UI, отсутствие поддержки.
5. Для `fork`/`extend` укажи, что берём и что меняем; для `adopt` — как использовать.
6. Для `build` — rationale «почему не X» и что именно делаем.
7. Проверь `analysis.json`: decision, primary, coverage, duplicateRisk, override, rationale, risks, nextAction.

## Запрещено

- Завышать coverage без evidence.
- Игнорировать GPL/несовместимую лицензию при форке.
- Менять must-have под найденный аддон.
- Оставлять `decision: build` без объяснения, почему существующее не подходит.

## Выход

`analysis.json` с однозначным решением; handoff developer'у содержит must-have, ограничения и открытые вопросы.
