# Маршрутизация моделей по агентам

Каждая роль фабрики запускается **на своей модели**. Источник истины —
[`config/agent-models.json`](../config/agent-models.json): провайдер, тег модели,
окно контекста, обоснование и fallback. `core/agent-models.mjs` валидирует реестр,
превращает роль в маршрут и печатает аргументы, которые нужно передать в запуск
агента. Никакой «модели по умолчанию» у роли нет: если роль не описана в реестре,
валидация падает.

## Матрица

| Роль | Модель | Provider | Effort | Context | Fallback |
|---|---|---|---|---|---|
| orchestrator | `deepseek-flash` (cloud) | deepseek-official | high | 128K | `waf-gpt-oss-20b` |
| researcher | `waf-gpt-oss-20b` (local) | ollama | medium | 32K | `deepseek-flash` |
| analyst | `deepseek-flash` (cloud) | deepseek-official | high | 128K | `waf-gpt-oss-20b` |
| developer | `waf-qwen2.5-coder-14b` (local) | ollama | — | 24K | `deepseek-flash` (low) |
| tester | `waf-qwen3-8b` (local) | ollama | medium | 32K | `waf-gpt-oss-20b` |
| release-manager | `waf-qwen3-14b` (local) | ollama | low | 32K | `deepseek-flash` |
| deployer | `waf-qwen3-8b` (local) | ollama | low | 32K | `deepseek-flash` |
| documentarian | `waf-qwen3-14b` (local) | ollama | low | 32K | `deepseek-flash` |

Таблицу генерирует сам реестр: `npm run agents -- matrix`.

## Почему так

Решающий фактор — размер входа и цена ошибки, а не «престиж» модели.

- **orchestrator — облако, high.** Держит `run.json` (до ~22 KB), handoff-блоки и
  состояние всех стадий; решения по гейтам многошаговые, ошибка ломает весь прогон.
- **analyst — облако, high.** Самый тяжёлый артефакт: `analysis.json` до 135 KB
  (~34K токенов, 96 кандидатов). Локальное окно 32K физически не вмещает вход и
  выход, а решение adopt/extend/fork/build определяет, писать ли аддон вообще.
- **researcher — локально, gpt-oss 20B.** Работа на 80% суммирующая:
  `research.json` ~53 KB, нужен 32K контекст и дисциплина источников; сам поиск и
  загрузка страниц — детерминированные инструменты.
- **developer — локально, qwen2.5-coder 14B, без reasoning effort.** Пишет Lua 5.1/TOC/XML
  по шаблону и спецификации; вход 10–20K токенов, доминирует качество кода.
  Coder-модель на 14B — лучший локальный компромисс под 16 GB VRAM. Модель
  нерассуждающая, поэтому `reasoning_effort` для неё **не передаётся вообще**:
  DSH отклоняет любой явный уровень (даже `off`) с
  `does not support reasoning effort "off"`.
- **tester — локально, qwen3 8B.** Механика: запустить `waf test`/`waf audit`,
  прочитать findings и чек-лист. Артефакты мелкие, важна скорость итераций.
- **release-manager — локально, qwen3 14B.** Semver, changelog, tag: контекст
  короткий, но нужен аккуратный русский текст и точная версия в TOC. 8B здесь
  заметно слабее, 14B легко помещается в VRAM.
- **deployer — локально, qwen3 8B.** Dry-run и чтение отчёта GitHub/CurseForge;
  всё существенное делает CLI/MCP, live всё равно требует человека.
- **documentarian — локально, qwen3 14B.** Пишет заметки vault по уже готовым
  гейтам и артефактам: нужен аккуратный русский текст и структура, но не
  многошаговое планирование. 14B хватает; fallback — облачный `deepseek-flash`
  при сложных/больших прогонах.

## Запуск роли с её моделью

DSH разрешает явный маршрут у ребёнка только если в сессии записана политика
`subagent/model-selection-policy` (см. ниже). Сам вызов выглядит так:

```json
{ "provider": "ollama", "model": "waf-qwen2.5-coder-14b", "reasoning_effort": "off" }
```

Аргументы всегда берутся из реестра, а не пишутся руками:

```bash
node core/agent-models.mjs spawn-args developer
# {"provider":"ollama","model":"waf-qwen2.5-coder-14b","reasoning_effort":"off"}

node core/agent-models.mjs spawn-args developer --escalate
# {"provider":"deepseek-official","model":"deepseek-flash","reasoning_effort":"low"}
```

То же для AgentTeams: `add_member({ name, role, provider, model, reasoning_effort })`.
Реестр ничего не запускает: когда роль запускается через DSH `subagent` или
AgentTeams, вызывающая сторона обязана передать эти поля при запуске —
наследование родительской модели считается ошибкой маршрутизации. Проверить,
что маршрут разрешён в текущей сессии, можно только на стороне DSH
(model-selection policy), а не из фабрики.

В MCP те же данные доступны без shell: `waf_agent_route { role, escalate? }`
возвращает `route` и готовый `spawnArgs`; вызов без `role` отдаёт всю матрицу.
Ответ помечен `advisory: true`: это контракт маршрута, а не спавн.

## Локальные модели

Базовая установка (Ollama уже слушает `127.0.0.1:11434`):

```bash
ollama pull gpt-oss:20b
ollama pull qwen3:14b
ollama pull qwen2.5-coder:14b
ollama pull qwen3:8b
```

Затем создаются производные теги `waf-*`, которые фиксируют `num_ctx`.
Без этого Ollama поднимает своё окно (часто 4K–8K), а DSH объявляет больше —
модель молча обрезает контекст. Блобы общие, дисковое место почти не тратится.
Окно у coder-модели меньше (24K), потому что на 32K KV-кэш не влезает в 16 GB
и часть модели уезжает в CPU.

```bash
derive() { printf 'FROM %s\nPARAMETER num_ctx %s\n' "$1" "$2" > /tmp/Modelfile; ollama create "$3" -f /tmp/Modelfile; }
derive gpt-oss:20b         32768 waf-gpt-oss-20b
derive qwen3:14b           32768 waf-qwen3-14b
derive qwen2.5-coder:14b   24576 waf-qwen2.5-coder-14b
derive qwen3:8b            32768 waf-qwen3-8b
```

Проверка соответствия реестра и установленных тегов:

```bash
node core/agent-models.mjs check --ollama
```

## Профиль DSH

Роут `ollama` живёт в `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (по умолчанию `~/.dsh/profiles/desktop/cordis.patch.yml`).
Нужны две вещи: модели в `llm-pi-ai` и allow-list в
`subagent-model-selection-settings` (эта строка вставляется слоем `dsh-web-app`).

```yaml
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      ollama:
        displayName: Ollama (local)
        api: openai-completions
        baseURL: http://127.0.0.1:11434/v1
        headers:
          Authorization: Bearer ollama
        models:
          - id: waf-gpt-oss-20b
            name: gpt-oss 20B (local, 32K)
            contextWindow: 32768
            maxTokens: 8192
            input: [ text ]
            reasoningEfforts: { off: null, low: low, medium: medium, high: high }
          # ... waf-qwen3-14b, waf-qwen3-8b — тот же набор уровней;
          # waf-qwen2.5-coder-14b объявлен как reasoningEfforts: false
- id: subagent-model-selection-settings
  name: "@deepseek-ai/dsh-tool-subagent/model-selection-settings"
  config:
    enabled: true
    allowedModels:
      - { provider: deepseek-official, model: deepseek-flash }
      - { provider: ollama, model: waf-gpt-oss-20b }
      - { provider: ollama, model: waf-qwen3-14b }
      - { provider: ollama, model: waf-qwen2.5-coder-14b }
      - { provider: ollama, model: waf-qwen3-8b }
```

Политика сэмплируется при создании Agent и **не пересэмплируется** у уже открытого
чата: после правки профиля нужно перезапустить DSH и открыть новый чат. Старый чат
продолжит отвечать ошибкой
`child LLM route "ollama/waf-…" is not allowed for this Session`.
Ту же политику редактирует страница Plugins в настройках — если она меняет
namespace, файл перезаписывается её значениями.

## Эскалация на облако

Fallback — не «на всякий случай», а правило с триггером:

| Роль | Когда эскалировать |
|---|---|
| developer | `waf test` упал дважды по одной причине; спецификация > 20K токенов; правка затрагивает SavedVariables/secret values |
| researcher | источников > 20 и нужно свести противоречия; Forever-специфика не находится |
| tester | findings противоречат друг другу; аудит даёт ложные срабатывания |
| release-manager | конфликт версий/TOC; changelog требует анализа diff |
| deployer | ошибка GitHub/CF API, которую не объясняет отчёт CLI |
| orchestrator | не удалось разрешить конфликт ролей за два круга |

Эскалация не отменяет гейты: `waf` всё равно проверяет артефакты.

## Референсный бенчмарк

Замер: GPU 16 GB VRAM, Ollama 0.40.16, Q4_K_M, `num_predict 220`, промпт ~200
токенов, один прогон на модель (`.tmp/bench.mjs`). Скорость — generation tok/s;
prompt-скорость сильно зависела от прогрева и здесь не показательна.

| Модель | Занято VRAM | Generation | Комментарий |
|---|---|---|---|
| `waf-qwen3-8b` (32K) | 10.0 GB | 143 tok/s | 100% GPU, самая быстрая для tester/deployer |
| `waf-qwen2.5-coder-14b` (24K) | 13.5 GB | 85 tok/s | на 32K было 15.7 GB и 93% GPU → 59 tok/s |
| `waf-qwen3-14b` (32K) | 14.4 GB | 83 tok/s | 100% GPU, близко к пределу |
| `waf-gpt-oss-20b` (32K) | 12.8 GB | 173 tok/s | MoE: быстрый, но 13 GB весов |

Вывод: 14B/20B помещаются в 16 GB только по одной штуке и с оглядкой на KV-кэш;
8B-маршруты переключаются заметно быстрее. Coder-модель пришлось урезать до 24K —
иначе ~1 GB уходил в CPU и скорость падала на треть.

## Ограничения

- Локальные маршруты объявлены с окном 32K (`waf-qwen2.5-coder-14b` — 24K) и
  `maxTokens 8192`. Этого хватает researcher/developer/tester/release/deployer,
  но не analyst.
- DSH проверяет `reasoning_effort` по списку уровней модели и падает с
  `does not support reasoning effort "<id>"`, если уровень не объявлен. Поэтому
  реестр хранит `reasoningEfforts` и `fallbackReasoningEffort` для каждой модели,
  а тест сверяет их с матрицей ролей.
- Для qwen3/gpt-oss «thinking» пишется в отдельное поле и делит `maxTokens` с
  ответом: при крошечном бюджете (40–220 токенов) ответ может прийти пустым, при
  8192 — приходит вместе с рассуждением (проверено на всех waf-* тегах). Coder
  объявлен нерассуждающим (без `reasoningEfforts` в профиле), поэтому его
  маршрут не содержит `reasoning_effort` и отвечает сразу.
- На 16 GB VRAM одновременно живёт только одна крупная модель; 8B-маршруты
  переключаются быстрее, 14B/20B выгружают друг друга.
- Проверка «в бою» требует нового чата DSH: до этого политика сессии не содержит
  локальных маршрутов.
