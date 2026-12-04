# Публикация MCP-сервера

Состояние на 2026-12-04. Это чек-лист и честный статус, а не заявление, что
публикация выполнена: в этой сессии её не было, токенов npm и владельца GitHub
для неё нет.

## Что уже готово

| Проверка | Команда | Результат |
|---|---|---|
| Сервер запускается по stdio и отдаёт 24 инструмента, 2 ресурса, 4 prompt-шаблона | `node mcp-server/server.mjs < test/mcp-smoke.jsonl` | `ready (24 tools, 2 resources, 4 prompts)` |
| Версия в `ServerInfo` берётся из `package.json` | `grep version package.json` | одна версия, без дубля в коде |
| Пакет собирается без мусора | `npm pack --dry-run` (при закрытом npm-cache: `--cache ./.npm-cache`) | 103 файла, 221.6 kB; в архив не попадают `runs/`, `addons/`, `vault/` (замер 2026-12-04) |
| Evals и новые docs попадают в архив | `npm pack --dry-run` | в списке есть `skills/*/evals/evals.json` и `docs/mcp-publishing.md` |
| Бинарь `waf` объявлен | `node -e "console.log(require('./package.json').bin)"` | `{ "waf": "./pipeline/cli.mjs" }` |
| Имя в npm свободно | `npm view wow-addon-factory version` | `E404` (проверено 2026-12-04) |

## Что блокирует публикацию

1. `"private": true` в `package.json` — осознанный переключатель, чтобы случайный
   `npm publish` не выпустил пакет. Перед публикацией его нужно снять решением
   владельца, а не «на всякий случай».
2. Нет npm-аутентификации в окружении: `npm whoami` требует логина; секреты в
   репозиторий не кладутся.
3. Нет `server.json` для официального MCP Registry. Он требует имени в формате
   `io.github.<owner>/<repo>`, публичного репозитория и опубликованного пакета,
   поэтому создавать его до этих шагов бессмысленно.

## Путь A — npm + MCP Registry

```bash
# 1. проверка содержимого архива (ничего не публикует)
npm pack --dry-run

# 2. логин владельца (интерактивно, не в CI)
npm login

# 3. снять private осознанно
node -e "const p=require('./package.json');p.private=false;require('fs').writeFileSync('package.json',JSON.stringify(p,null,2)+'\n')"

# 4. публикация
npm publish --access public

# 5. только после этого — server.json и mcp-publisher из
#    https://github.com/modelcontextprotocol/registry
```

После публикации подключение в DSH остаётся тем же stdio-процессом, только
команда меняется с локального пути на `npx -y wow-addon-factory@<version>` (или
`waf mcp`).

## Путь B — установка из git (работает без публикации)

```bash
npm install -g "git+https://github.com/<owner>/wow-addon-factory.git"
waf mcp    # печатает абсолютный путь к серверу для DSH
```

Это единственный способ распространять сервер прямо сейчас; он не требует npm
и не создаёт иллюзии «опубликовано».

## Путь C — DSH-bundle

Плагин-бандл DSH даст установку через `plugin_manager` и обновления без npm.
Не реализован: нужен `cordis.patch.yml` и провайдерская обёртка вокруг
`mcp-server/server.mjs`. До этого шага «публикация» = путь A или B.

## Как проверить, что опубликовано

```bash
npm view wow-addon-factory version dist.tarball
npx -y wow-addon-factory@<version> --help   # через waf mcp, если bin без --help
```

Если `npm view` отдаёт `E404`, публикации нет — это объективный признак, а не
отчёт агента.
