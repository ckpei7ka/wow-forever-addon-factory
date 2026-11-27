# GitHub Actions: сборка и релиз

## Что создаёт шаблон

```
.github/workflows/ci.yml       # проверка на push/PR
.github/workflows/release.yml  # релиз по тегу
.pkgmeta                       # правила упаковки
```

## CI

Триггеры: push в `main`, pull request, ручной запуск.

```yaml
permissions:
  contents: read
jobs:
  validate:
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: "3.12" }
      - run: python tools/validate.py
      - run: python tools/package.py
      - uses: actions/upload-artifact@v4
        with:
          name: addon-zip
          path: dist/*.zip
```

`tools/validate.py` проверяет:

- TOC: `Interface` 16001, `Title`, `Version`, перечисленные файлы, дубли, пути;
- Lua 5.1: `goto`, `//`, битовые операторы, `loadstring`, `RunScript`, `require`, `io.*`, `os.*`;
- release-пламбинг: наличие `.pkgmeta`, workflow, `.luacheckrc`;
- предупреждения не валят сборку, ошибки — валят.

`luacheck` — отдельная advisory-джоба, ставится через `luarocks`. Шаг сам разбирает код возврата `luacheck`: `0` — чисто, `1` — только предупреждения (аннотация `::warning::`, job остаётся зелёным), `2+` — синтаксические ошибки, неверные inline-опции или сломанный конфиг (job падает). Поэтому предупреждения не блокируют релиз, а настоящие ошибки линтера видны сразу.

Клиентские глобалы WoW перечислены в `.luacheckrc`: в `read_globals` — то, что даёт клиент, в `globals` — то, что аддон создаёт сам (`SLASH_*`, `SlashCmdList`). Когда аддон начинает использовать новый API клиента, имя нужно добавить в `read_globals`, иначе luacheck покажет ложное `undefined variable`.

## Release

Триггер:

```yaml
on:
  push:
    tags: ["*"]
```

Релиз:

```yaml
permissions:
  contents: write
jobs:
  release:
    runs-on: ubuntu-latest
    env:
      CF_API_TOKEN: ${{ secrets.CF_API_TOKEN }}
      WAGO_API_TOKEN: ${{ secrets.WAGO_API_TOKEN }}
      GITHUB_OAUTH: ${{ secrets.GITHUB_TOKEN }}
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: BigWigsMods/packager@v2.7.0
        with:
          args: -g 1.60.1 -p 123456 -a abcdefgh
```

Почему именно `v2.7.0`:

- Forever поддержан с **2.6.0** (PR #202);
- **2.7.0** разрешил `16001` в `-Mainline.toc` (issue #204);
- `@v2` в окне 2026-10-07…11-05 мог собрать неверный артефакт — фиксируйте версию.

`-g 1.60.1` не обязателен (packager сам определяет `16???` как Forever), но полезен, если в TOC перечислены Retail/Classic, а артефакт нужен только Forever.

Что делает packager:

1. читает `.pkgmeta`, собирает файлы, применяет ignore/move-folders/externals;
2. генерирует changelog от предыдущего тега;
3. делает zip и nolib-вариант (если включено);
4. загружает GitHub Release, CurseForge, Wago;
5. WoWInterface для Forever **не** загружает (не поддерживается).

## Секреты

| Секрет | Обязателен | Где взять |
|---|---|---|
| `CF_API_TOKEN` | для CurseForge | authors.curseforge.com → Settings → API Tokens |
| `WAGO_API_TOKEN` | опционально | addons.wago.io/account/apikeys |
| `GITHUB_TOKEN` | встроенный | Actions выдаёт автоматически |

`GITHUB_TOKEN` должен иметь `contents: write`, иначе GitHub Release упадёт с `Resource not accessible by integration`.

## Теги и версии

- Тег = версия: `1.2.0` (или `v1.2.0`).
- `## Version` в TOC должен совпадать с тегом.
- Packager берёт имя тега для имени файла и changelog.
- Аннотированный тег предпочтителен: `git tag -a 1.2.0 -m "1.2.0"`.
- Пуш тега: `git push origin 1.2.0`.

`waf deploy --live` создаёт тег через GitHub API и release. Локальный git не обязателен.

## Первый репозиторий

1. Создать пустой репозиторий на GitHub (или дать `waf deploy --live --owner <user>` создать его).
2. Добавить `## X-Curse-Project-ID` в TOC (или `-p`).
3. Закоммитить и запушить `main`.
4. Убедиться, что CI зелёный.
5. Создать первый релизный тег — запустится release workflow.
6. Первый файл CurseForge всё равно загрузить вручную (политика модерации).

## Troubleshooting

| Симптом | Причина | Решение |
|---|---|---|
| `Resource not accessible by integration` | нет `contents: write` | добавить `permissions` |
| `No files for this game version` | файл не помечен Forever 1.60.1 | проверить `-g`, TOC, метаданные |
| Packager не видит проект | нет `X-Curse-Project-ID` и `-p` | добавить директиву/флаг |
| CI падает на `validate.py` | TOC/Lua ошибка | запустить локально `python tools/validate.py` |
| Артефакт с двумя корнями | неверный `package-as`/zip | проверить `.pkgmeta`, `waf test` |
| Релиз не стартует | тег не запушен | `git push origin <tag>` |

## Локальная проверка перед пушем

```bash
python tools/validate.py
python tools/package.py
unzip -l dist/*.zip
```

Или через фабрику:

```bash
waf test <run-id>
waf verify <run-id>
```
