# Публикация MCP-сервера

Состояние на 2026-12-04. Ниже разделены две вещи, которые легко спутать:
выкладка исходников на GitHub (сделана) и публикация npm-пакета (не сделана).
«Сделано» здесь означает конкретный коммит и ответ API, а не отчёт агента.

## Что уже выложено

| Что | Где | Чем проверено |
|---|---|---|
| Исходники 0.3.0 | `main` = `64b011e` | `GET /repos/ckpei7ka/wow-forever-addon-factory/commits/main` → `64b011e` |
| Теги релизов | `v0.1.0`, `v0.2.0`, `v0.3.0` (аннотированные) | `GET /git/ref/tags/v0.3.0` → тег `c12bd1a` |
| Репозиторий | https://github.com/ckpei7ka/wow-forever-addon-factory, public, default `main` | API `pushed_at = 2026-12-04T05:38:30Z` |
| npm-пакет | не опубликован | `npm view wow-addon-factory version` → `E404` |

Пуш был fast-forward (`a0090c2..64b011e`, 37 добавленных и 44 изменённых файла,
ни одного удаления), теги до этого на remote отсутствовали.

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

### Примечание окружения: git к GitHub из DSH-песочницы

Встроенный в песочницу `git` (`niugit`) собран только с schannel, и TLS к GitHub
падает ещё до аутентификации:

```
fatal: unable to access 'https://github.com/...': schannel:
AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS (0x8009030e)
warning: Ignoring unavailable SSL backend 'openssl'; using 'schannel' instead
```

Это не проблема прав или токена — `-c http.sslBackend=openssl` там просто
недоступен. Рабочий обход: системный Git for Windows (2.56.0) с openssl:

```bash
GIT="/c/Program Files/Git/cmd/git.exe"
"$GIT" -c http.sslBackend=openssl fetch origin
"$GIT" -c http.sslBackend=openssl -c http.extraHeader="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$TOKEN" | base64 -w0)" push origin main
```

Токен передаётся разово заголовком: он не попадает ни в `origin`-URL, ни в
`.git/config`, ни в историю (`git grep` по всем ревизиям чист).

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
