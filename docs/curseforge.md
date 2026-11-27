# CurseForge: проект, токены, первая загрузка

Forever — не отдельная игра в CurseForge, а **flavor/версия файла** внутри игры World of Warcraft. Отдельный проект создавать не нужно, нужно правильно проставить версию файла.

## 1. Создание проекта

1. Открыть `https://authors.curseforge.com/#/projects/create/choose-game`.
2. Игра: **World of Warcraft**, класс: **Addons**.
3. Заполнить название, summary, описание, категории, лицензию.
4. Взять **Project ID** из бокса «About Project» или из URL дашборда.

Project ID — число (например, `123456`). Оно же идёт в TOC:

```toc
## X-Curse-Project-ID: 123456
```

или в аргумент packager `-p 123456`, или в `waf deploy --curse-id 123456`.

## 2. Токен автора

1. `https://authors.curseforge.com/#/settings/api-tokens`.
2. Создать токен, скопировать **один раз**.
3. Положить в `.env` / GitHub Secrets как `CF_API_TOKEN`.

Это **не** API-ключ для чтения каталога (`CURSEFORGE_API_KEY`). Для ресёрча нужен ключ из `https://console.curseforge.com/`; для загрузки — author token.

```bash
# .env (не коммитить)
CF_API_TOKEN=...
CURSEFORGE_API_KEY=...        # опционально, для ресёрча
CURSEFORGE_PROJECT_ID=123456  # опционально, дефолт для waf
```

## 3. Первая загрузка — вручную

Политика CurseForge: проект уходит на модерацию только после первого файла. API-загрузка первого файла не гарантируется, поэтому:

1. `waf deploy <run> --owner <gh> --curse-id 123456 --live --first-upload-manual`
2. Пайплайн соберёт zip и покажет ссылку на Files tab.
3. Загрузить zip вручную в дашборде.
4. На форме выбрать **Forever → 1.60.1** (не Retail!).
5. Тип файла: **Release** (Alpha/Beta не синхронизируются с приложением).
6. Дождаться модерации.
7. Повторить deploy с `--manual-upload-confirmed`, чтобы `verify` увидел подтверждение.

Дальше файлы можно загружать через API или через GitHub Actions (packager).

## 4. Версия файла через API

`16001` — это TOC Interface, **не** ID версии для upload API. Нужен числовой ID версии игры:

```bash
curl -s "https://wow.curseforge.com/api/game/versions" \
  -H "X-Api-Token: $CF_API_TOKEN" |
  jq '.[] | select(.gameVersionTypeID == 88568 and .name == "1.60.1")'
```

Ответ содержит `id` — его и надо передавать в `gameVersions`. `waf` делает это сам через `resolveForeverGameVersion`.

## 5. Upload API

```bash
curl -X POST "https://wow.curseforge.com/api/projects/123456/upload-file" \
  -H "X-Api-Token: $CF_API_TOKEN" \
  -F 'metadata={
        "changelog": "- Fixed ...",
        "changelogType": "markdown",
        "displayName": "MyAddon 1.2.0 (Forever)",
        "gameVersions": [<numeric-id>],
        "gameVersionNames": ["1.60.1"],
        "releaseType": "release",
        "isMarkedForManualRelease": false
      };type=application/json' \
  -F "file=@dist/MyAddon-1.2.0.zip"
```

Успех: `{"id": <fileId>}`.

Обновление существующего файла: `POST /api/projects/{projectId}/update-file` с `fileID`.

`waf deploy` использует `gameVersionNames: ["1.60.1"]` и резолвит numeric ID; если резолв не удался — гейт падает с понятной ошибкой.

## 6. GitHub Actions (рекомендуемый путь)

В шаблоне уже есть `.github/workflows/release.yml`:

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
        with: { args: -g 1.60.1 -p 123456 }
```

Секреты: `Settings → Secrets and variables → Actions`. `GITHUB_TOKEN` встроенный, добавлять не нужно.
Тег должен совпадать с `## Version` в TOC, например `1.2.0` (packager берёт имя тега как версию).

## 7. Частые ошибки

| Ошибка / симптом | Причина | Решение |
|---|---|---|
| `403 Forbidden` | неверный/просроченный токен, нет прав на проект | новый author token, проверить project ID |
| `400 gameVersions` | передан `16001` вместо numeric ID | резолвить через `/api/game/versions` |
| Файл не виден в приложении | нет Release-файла или не проставлен Forever 1.60.1 | загрузить Release, отметить версию |
| «No files for this game version» | файл не помечен 1.60.1 | перезалить/обновить метаданные |
| Проект «Under Review» | первая модерация | подождать, не спамить загрузками |
| `X-Curse-Project-ID` не найден | TOC без директивы и нет `-p` | добавить директиву или флаг |

## 8. Wago (опционально)

- Проект: `https://addons.wago.io/developers`, ID 8 символов → `## X-Wago-ID`.
- Токен: `https://addons.wago.io/account/apikeys` → `WAGO_API_TOKEN`.
- Forever поддерживается: канал `forever`, версия `1.60.1`; TOC-суффиксы `-Camelot`, `_Camelot`, `-Forever`, `_Forever`.
- Packager загружает Wago автоматически, если задан `X-Wago-ID` и токен.

## 9. Чек-лист релиза

- [ ] `## Version` = тег = `displayName`.
- [ ] `## X-Curse-Project-ID` в TOC (или `-p`).
- [ ] Zip с одним верхним каталогом.
- [ ] `## Interface: 16001` внутри zip.
- [ ] Changelog не пустой.
- [ ] Первый файл загружен вручную и прошёл модерацию.
- [ ] Секреты не попали в git/log.
- [ ] После релиза: `waf verify <run>`.
