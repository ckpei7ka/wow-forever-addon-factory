/**
 * Obsidian knowledge vault for the addon factory.
 *
 * One note per thing: a run, an addon, a release, a diagnostic pass, an error
 * signature, a reusable pattern. The vault is machine-updated (generated blocks
 * between `<!-- waf:start -->` / `<!-- waf:end -->`) and human-editable outside
 * those blocks, so re-running `waf document` never destroys manual notes.
 *
 * The error notes are the anti-repeat layer: `searchKnowledge()` is what an
 * agent calls before scanning/diagnosing anything again, and `ERROR_CATALOG`
 * carries the known cause/fix for every gate the pipeline can fail.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { ROOT, ensureDir, exists, nowIso, readJsonIfExists, slugify, walk, writeText } from "./util.mjs";
import { compareSemver } from "./version.mjs";

export const VAULT_DIR = path.join(ROOT, "vault");

export const MARK_START = "<!-- waf:start -->";
export const MARK_END = "<!-- waf:end -->";

export const VAULT_SECTIONS = Object.freeze({
  runs: "10-Runs",
  addons: "20-Addons",
  errors: "30-Errors",
  diagnostics: "40-Diagnostics",
  patterns: "50-Patterns",
  releases: "60-Releases",
  templates: "_templates",
});

const SECTION_INDEX = Object.freeze({
  runs: ["_Runs.md", "Прогоны"],
  addons: ["_Addons.md", "Аддоны"],
  errors: ["_Errors.md", "Ошибки"],
  diagnostics: ["_Diagnostics.md", "Диагностика"],
  patterns: ["_Patterns.md", "Паттерны"],
  releases: ["_Releases.md", "Релизы"],
});

/**
 * Known explanations for every gate the pipeline can fail.
 * Key is `<stage>/<gate>`; values are written into the error note on first sight.
 */
export const ERROR_CATALOG = Object.freeze({
  "research/sources_attempted": {
    title: "Research не опросил ни одного источника",
    severity: "medium",
    cause: "Все источники отключены флагами `--no-*`, либо модуль ресёрча не смог инициализировать ни один адаптер (сеть/конфигурация).",
    fix: "Проверить `waf doctor`, доступ к `api.github.com` и CurseForge; не отключать все источники одновременно. Повторить `waf research <id>`.",
    verify: "В `research.json` `sources.length > 0`, у каждого источника есть статус (ok/blocked).",
    prevention: "Начинать с дефолтного набора источников; отключать только проблемный и фиксировать причину в notes.",
  },
  "research/candidates_found": {
    title: "Ресёрч не нашёл кандидатов",
    severity: "medium",
    cause: "Запрос слишком узкий/длинный, либо источники без ключей вернули пусто. Для нового аддона это может быть честный gap, а не сбой.",
    fix: "Повторить с коротким запросом (2–3 слова, например `cooldown timer`), проверить `CURSEFORGE_API_KEY`/`GITHUB_TOKEN`; при подтверждённом gap — `--allow-empty` с записью причины.",
    verify: "`waf research <id>` PASS; `research.json.candidates` непустой либо `allowEmpty` с причиной в notes.",
    prevention: "Искать по 2–3 ключевым словам и синонимам отдельными прогонами; пустой результат не считать доказательством отсутствия аддона.",
  },
  "research/forever_classified": {
    title: "Ни один кандидат не подтверждён как Forever",
    severity: "high",
    cause: "Кандидаты найдены, но без доказательств Forever: нет TOC 16001, клиента 1.60.1, `_forever_` или сборки в каталогах Forever.",
    fix: "Открыть TOC/README кандидата и зафиксировать evidence вручную в `research.json.notes`; без evidence не выбирать adopt/extend; при сомнении — решение build.",
    verify: "У выбранного кандидата `supportsForever: true` и непустой `foreverEvidence`; иначе analysis обязан вернуть build.",
    prevention: "Проверять Forever-сборку до оценки покрытия требований.",
  },
  "research/coverage_complete": {
    title: "Проверка дублей неполная — research её не пропускает",
    severity: "high",
    cause: "Один из источников поиска недоступен (нет CURSEFORGE_API_KEY, отклонён GITHUB_TOKEN или источник заблокирован), поэтому отсутствие совпадения не доказывает уникальность идеи.",
    fix: "Починить источник: `CURSEFORGE_API_KEY` для поиска CurseForge (CF_API_TOKEN не подходит), валидный `GITHUB_TOKEN` в `.env`. Если неполная проверка осознанно допустима — `--allow-partial`.",
    verify: "`research.json.coverage = full` и все `sources[].ok = true`, либо в `run.json` зафиксирован флаг allow-partial и предупреждение о partial coverage.",
    prevention: "Не считать пустую выдачу доказательством уникальности; сначала настроить ключи, потом запускать intake.",
  },
  "research/duplicate_screened": {
    title: "Найден похожий аддон — пайплайн должен остановиться",
    severity: "high",
    cause: "Релевантность кандидата высокая: совпадает имя/ключевые слова и домен. Строить новый аддон в этом случае — дублирование уже существующего.",
    fix: "Запустить `waf analysis <id>` и сравнить кандидата; выбрать adopt/extend/fork. Если новый аддон действительно нужен — `waf analysis <id> --build --reason \"почему\"`.",
    verify: "`research.json.duplicateRisk` и `closest` отражают кандидата; `analysis.no_existing_addon` PASS только при build с валидным override.",
    prevention: "Не игнорировать предупреждение STOP и не запускать develop в обход analysis.",
  },
  "analysis/no_existing_addon": {
    title: "Analysis остановил пайплайн: идея уже реализована",
    severity: "blocker",
    cause: "Решение adopt/extend/fork, либо высокий duplicateRisk без валидного override — пайплайн не должен создавать копию существующего аддона.",
    fix: "Использовать существующий аддон (adopt), отправить PR/модуль (extend) или форк (fork). Если нужен именно новый — rerun с `--build --reason \"почему это не дубль\"`.",
    verify: "`run.decision.decision = build` и `override.valid = true` с записанной причиной, либо аддон не создаётся.",
    prevention: "Искать короткими запросами до intake; не считать пустой CurseForge-поиск доказательством уникальности.",
  },
  "analysis/research_present": {
    title: "Analysis запущен без валидного research.json",
    severity: "high",
    cause: "`research.json` отсутствует, пуст или повреждён; стадия не имеет входных данных.",
    fix: "Прогнать `waf research <id>` заново. Не создавать/править `research.json` вручную.",
    verify: "`analysis` читает `research.candidates` как массив и пишет `analysis.json`.",
    prevention: "Не удалять артефакты стадий вручную; для повтора использовать rerun стадии.",
  },
  "analysis/forever_supported": {
    title: "Adopt/extend выбран без подтверждения Forever",
    severity: "blocker",
    cause: "Решение `adopt`/`extend` указывает на кандидата без подтверждённой Forever-сборки (TOC 16001, клиент 1.60.1, `_forever_`).",
    fix: "Собрать evidence (TOC/README/каталог Forever) и записать в `research.json`; если подтверждения нет — сменить решение на `build`/`fork`.",
    verify: "`analysis.json.primary.supportsForever === true`, `foreverEvidence` непустой; гейт `analysis.forever_supported` PASS.",
    prevention: "Не выбирать adopt/extend по звёздам/описанию; проверять TOC и сборку до оценки покрытия.",
  },
  "analysis/decision": {
    title: "Решение analysis вне допустимого набора",
    severity: "blocker",
    cause: "`decide()` вернул значение вне adopt/extend/fork/build — обычно повреждён spec или нестандартный кандидат.",
    fix: "Проверить `spec.json` и `research.json`; решение вычисляется детерминированно. Не подменять `analysis.json` руками.",
    verify: "`analysis.json.decision` — одно из `adopt|extend|fork|build`.",
    prevention: "Не редактировать артефакты стадий вручную.",
  },
  "analysis/rationale": {
    title: "Решение без обоснования",
    severity: "medium",
    cause: "`rationale` пуст — такой результат нельзя проверить или объяснить пользователю.",
    fix: "Исправить формирование rationale в `core/analyze.mjs`, затем rerun analysis. Не дописывать rationale только в артефакт.",
    verify: "`analysis.json.rationale[0]` непустой и ссылается на покрытие/риски.",
    prevention: "Любое решение должно иметь проверяемое обоснование.",
  },
  "analysis/override_recorded": {
    title: "Override build не зафиксирован",
    severity: "medium",
    cause: "Запрошен `--build`, но решение не build, либо причина override не записана.",
    fix: "Rerun с `--build` и причиной либо убрать флаг.",
    verify: "`analysis.json.decision = build`, в rationale есть причина override.",
    prevention: "Override — только осознанно и с текстом причины.",
  },
  "develop/addon_dir": {
    title: "Каталог аддона не создан",
    severity: "blocker",
    cause: "Неверный путь, нет прав или `--source` указывает на несуществующий каталог.",
    fix: "Проверить `run.addon.dir` и права; запустить без `--source` для скаффолда из шаблона.",
    verify: "`waf develop <id>` PASS, каталог существует и содержит основной .toc.",
    prevention: "Не менять `addon.dir` руками после intake.",
  },
  "develop/toc_present": {
    title: "В каталоге нет основного TOC",
    severity: "blocker",
    cause: "TOC отсутствует или его имя не совпадает с папкой аддона.",
    fix: "Создать `<Folder>.toc` из `templates/addon/`; основной TOC должен называться как папка.",
    verify: "`waf validate <dir>` находит ровно один main TOC.",
    prevention: "Скаффолдить только через `waf develop`, не переименовывать папку после.",
  },
  "develop/toc_interface": {
    title: "TOC не объявляет Interface 16001",
    severity: "blocker",
    cause: "TOC скопирован из retail/mainline (например, 120100) или интерфейс не заменён после порта.",
    fix: "Поставить `## Interface: 16001` в основной TOC. Для Forever допустим именно 16001; перечисление нескольких версий не делает аддон Forever-совместимым.",
    verify: "`waf validate <dir>` → `toc_interface` PASS; TOC внутри zip тоже содержит 16001.",
    prevention: "Скаффолдить из `templates/addon/`; при порте первым делом править TOC, потом код.",
  },
  "develop/toc_files": {
    title: "TOC ссылается на отсутствующие файлы",
    severity: "high",
    cause: "Список файлов в TOC рассинхронизирован с диском: файл удалён/переименован или указан дважды.",
    fix: "Синхронизировать список с диском, убрать дубликаты.",
    verify: "`waf validate <dir>` → `toc_files` PASS.",
    prevention: "Добавлять файл в TOC и на диск одним изменением.",
  },
  "develop/lua_lint": {
    title: "Lua 5.1 hazard в коде аддона",
    severity: "blocker",
    cause: "Использована конструкция не из Lua 5.1: `goto`, `//`, битовые операторы, `loadstring`, `require` и т.п.",
    fix: "Переписать под Lua 5.1; в сообщении указаны файл и строка.",
    verify: "`waf validate <dir>` → `lua_lint` PASS.",
    prevention: "Запускать линтер после каждого блока правок, а не перед релизом.",
  },
  "develop/xml_valid": {
    title: "Некорректный XML",
    severity: "high",
    cause: "Несбалансированные теги или атрибуты в XML-файле.",
    fix: "Исправить XML по сообщению линтера; проверить закрывающие теги.",
    verify: "`waf validate <dir>` → `xml_valid` PASS.",
    prevention: "Не генерировать XML конкатенацией строк без проверки.",
  },
  "test/audit_errors": {
    title: "Аудит нашёл ошибки аддона",
    severity: "blocker",
    cause: "Реальные Forever-ошибки: SavedVariables без `ADDON_LOADED`, сравнение secret values, пустой realm ID, запрещённые API.",
    fix: "Исправить findings по file:line; не отключать аудит и не понижать правила.",
    verify: "`waf test` → `audit_errors` PASS (0 errors).",
    prevention: "Читать `docs/forever-platform.md` до написания UI/combat-кода.",
  },
  "test/audit_warnings": {
    title: "Strict-аудит нашёл предупреждения",
    severity: "medium",
    cause: "`--strict` включает warnings как гейт; обычно это потенциальные Forever-проблемы.",
    fix: "Разобрать warnings; подавлять только с причиной и комментарием.",
    verify: "`waf test --strict` PASS.",
    prevention: "Не гонять strict на черновике; сначала обычный test.",
  },
  "test/package_build": {
    title: "Не удалось собрать zip",
    severity: "blocker",
    cause: "Нет файлов, конфликт `.pkgmeta`, нет прав на `dist/`.",
    fix: "Проверить `.pkgmeta` и права; собрать вручную `waf package <dir>` для диагностики.",
    verify: "zip существует и его размер > 0.",
    prevention: "Не держать `dist/` внутри каталога аддона.",
  },
  "test/zip_toc": {
    title: "В zip нет TOC",
    severity: "blocker",
    cause: "Упакован не тот каталог/верхний уровень, TOC не попал в архив.",
    fix: "Собирать из `addons/<Name>`; проверить один верхний уровень.",
    verify: "В архиве есть `<Addon>/<Addon>.toc`.",
    prevention: "Паковать только каталог аддона, не корень репозитория.",
  },
  "test/zip_interface": {
    title: "TOC внутри zip не 16001",
    severity: "blocker",
    cause: "TOC правили после сборки zip; архив содержит старую версию.",
    fix: "Пересобрать zip после правки TOC.",
    verify: "TOC внутри zip содержит `Interface: 16001`.",
    prevention: "Пересобирать zip после любых правок TOC/версии.",
  },
  "test/zip_layout": {
    title: "В zip больше одного верхнего каталога",
    severity: "high",
    cause: "В архив попали `dist/`, `docs/` или другая лишняя папка.",
    fix: "Исключить лишнее через `.pkgmeta` или собирать только каталог аддона.",
    verify: "`topLevel.length === 1`.",
    prevention: "Не паковать корень репозитория.",
  },
  "version/semver": {
    title: "Некорректная или пониженная версия",
    severity: "high",
    cause: "Версия не semver либо downgrade без разрешения.",
    fix: "Указать `--bump`/`--set x.y.z`; downgrade — только `--allow-downgrade` с причиной.",
    verify: "`version.json` содержит semver, версия монотонна.",
    prevention: "Не править `## Version` в TOC руками.",
  },
  "version/toc_updated": {
    title: "Версия не обновилась ни в одном TOC",
    severity: "high",
    cause: "Нет `## Version`, неверный путь или TOC не найден.",
    fix: "Проверить TOC-файлы аддона; стадия пишет версию во все TOC.",
    verify: "`## Version` обновлён во всех TOC аддона.",
    prevention: "Один основной TOC; остальные — только при необходимости.",
  },
  "version/changelog": {
    title: "Changelog не обновлён",
    severity: "medium",
    cause: "Нет `--notes`/git-истории, либо секция этой версии уже есть.",
    fix: "Добавить `--notes \"- ...\"` или тег; повторная версия не дублируется намеренно.",
    verify: "`CHANGELOG.md` содержит `## [x.y.z]`.",
    prevention: "Писать changelog до тега/релиза.",
  },
  "version/tag": {
    title: "Локальный git tag не создан",
    severity: "medium",
    cause: "Нет git, sandbox запрещает процессы (`spawn EPERM`) или тег уже существует.",
    fix: "Тег опционален; для live его ставит GitHub API. Не требовать локальный git в песочнице.",
    verify: "`git tag` локально или ref в GitHub.",
    prevention: "Не делать локальный tag обязательным гейтом.",
  },
  "deploy/zip": {
    title: "Нет собранного zip перед деплоем",
    severity: "blocker",
    cause: "`test` не проходил или `dist/` очищен.",
    fix: "Прогнать `waf test <id>` перед deploy.",
    verify: "`deploy.zip.file` существует.",
    prevention: "Deploy всегда после test.",
  },
  "deploy/github": {
    title: "GitHub-деплой не прошёл",
    severity: "high",
    cause: "Нет токена/owner, репозиторий уже занят другим владельцем, нет прав `repo`.",
    fix: "Задать `GITHUB_TOKEN` и `--owner`; проверить права и имя repo.",
    verify: "`verifyRepo` OK, `repoUrl` доступен.",
    prevention: "Сначала dry-run, потом live.",
  },
  "deploy/curseforge": {
    title: "CurseForge-деплой не прошёл",
    severity: "high",
    cause: "Нет `CF_API_TOKEN`/project ID, первый файл не загружен вручную, либо dry-run вернул blockers.",
    fix: "Создать проект, загрузить первый файл вручную в dashboard, затем `--manual-upload-confirmed`; токен — только из env.",
    verify: "`deploy.json.curseforge.ok` и есть fileId/URL.",
    prevention: "Первый upload — только вручную; не считать HTTP 200 успехом без fileId.",
  },
  "deploy/tag": {
    title: "Live-тег не создан",
    severity: "medium",
    cause: "Нет прав Contents или тег уже существует.",
    fix: "Проверить права токена; удалить конфликтующий тег или выпустить новую версию.",
    verify: "Ref существует в GitHub.",
    prevention: "Ставить тег после успешного push.",
  },
  "deploy/live_confirmed": {
    title: "Live-деплой без подтверждения",
    severity: "high",
    cause: "Live запрошен без явного «да» пользователя — сработал предохранитель.",
    fix: "Получить явное подтверждение, затем `--live`; зафиксировать подтверждение в notes.",
    verify: "`deploy.json.live = true` и подтверждение записано.",
    prevention: "Никогда не автоматизировать подтверждение live.",
  },
  "verify/zip_present": {
    title: "zip исчез между deploy и verify",
    severity: "blocker",
    cause: "`dist/` очищен или другой прогон перезаписал каталог.",
    fix: "Пересобрать zip и повторить deploy dry-run; проверить путь в `deploy.json`.",
    verify: "`verify` → `zip_present` PASS.",
    prevention: "Не чистить `runs/<id>/dist` до verify.",
  },
  "verify/zip_interface": {
    title: "В zip старый TOC",
    severity: "blocker",
    cause: "Пересборка не выполнена после правки TOC.",
    fix: "Пересобрать zip и повторить verify.",
    verify: "TOC в zip содержит 16001.",
    prevention: "Один zip на версию, пересборка после правок TOC.",
  },
  "verify/zip_installable": {
    title: "zip не установится",
    severity: "blocker",
    cause: "Zip пустой или без TOC.",
    fix: "Проверить сборку и пересобрать; проверить один верхний каталог.",
    verify: "`entries > 0` и TOC найден.",
    prevention: "Тест установки на чистом клиенте перед релизом.",
  },
  "verify/github_reachable": {
    title: "GitHub repo недоступен",
    severity: "medium",
    cause: "Repo private/404 или нет токена.",
    fix: "Проверить owner/repo и токен; для private без токена это ожидаемо.",
    verify: "`verifyRepo` OK.",
    prevention: "Фиксировать видимость repo в run note.",
  },
  "verify/curseforge_tracked": {
    title: "CurseForge проект/файл не отслеживается",
    severity: "medium",
    cause: "Неверный project ID или файл ещё не загружен.",
    fix: "Проверить project ID и страницу проекта; загрузить файл.",
    verify: "CF URL отвечает, fileId присутствует.",
    prevention: "Не считать 200 без fileId успехом.",
  },
  "document/vault_ready": {
    title: "Vault не создаётся/не читается",
    severity: "high",
    cause: "Нет прав, путь занят файлом или `WAF_VAULT_DIR` указывает не туда.",
    fix: "Проверить `--vault`/`WAF_VAULT_DIR` и права; путь должен быть каталогом.",
    verify: "`waf document <id>` → `vault_ready` PASS.",
    prevention: "Держать vault внутри workspace по умолчанию.",
  },
  "document/notes_written": {
    title: "Заметки прогона/аддона не записались",
    severity: "high",
    cause: "Ошибка файловой системы при записи vault.",
    fix: "Проверить права и свободное место; rerun document.",
    verify: "Файлы существуют и содержат маркеры `waf:start`.",
    prevention: "Не редактировать vault во время выполнения стадии.",
  },
  "document/diagnostics_logged": {
    title: "Число diagnostic-заметок не совпало со стадиями",
    severity: "medium",
    cause: "Стадии изменились во время записи или заметка не создалась.",
    fix: "Rerun document; не запускать его параллельно с другими стадиями.",
    verify: "Одна заметка на пару run+stage.",
    prevention: "Document — последняя стадия, без параллельных запусков.",
  },
  "document/errors_indexed": {
    title: "Индекс ошибок неполный",
    severity: "medium",
    cause: "Обрыв записи или ручное переименование error-заметки.",
    fix: "Rerun document; не переименовывать error-заметки вручную.",
    verify: "Все id из отчёта есть в `_Errors.md`.",
    prevention: "Менять состояние через frontmatter, не через имя файла.",
  },
  "document/links_resolve": {
    title: "Битые wikilinks в сгенерированных заметках",
    severity: "medium",
    cause: "Заметка переименована/удалена, ссылка осталась.",
    fix: "Вернуть имя или обновить ссылку; rerun document.",
    verify: "`links_resolve` PASS.",
    prevention: "Не переименовывать run/addon/error заметки без обновления ссылок.",
  },
});

const GENERIC_EXPLANATION = Object.freeze({
  title: "Стадия упала с исключением",
  severity: "high",
  cause: "Исключение вне обычных гейтов. Точный текст — в `run.json` (`stages.<stage>.notes`) и в артефакте стадии.",
  fix: "Прочитать notes стадии, устранить причину, повторить стадию. `--force` не является исправлением.",
  verify: "Стадия завершается и пишет артефакт.",
  prevention: "Не обходить исключения через `--force`; чинить причину и добавлять тест.",
});

function dateOnly(value) {
  const iso = value ? new Date(value) : new Date();
  return Number.isNaN(iso.getTime()) ? nowIso().slice(0, 10) : iso.toISOString().slice(0, 10);
}

function cell(value) {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 300);
}

function oneLine(value, max = 300) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function safeId(value) {
  return slugify(String(value ?? "unknown")).replace(/^-+|-+$/g, "") || "unknown";
}

function relPosix(from, to) {
  return path.relative(from, to).split(path.sep).join("/");
}

async function readTextIfExists(file) {
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function errorIdFor(stage, gate) {
  return `ERR-${safeId(stage)}-${safeId(gate)}`;
}

/**
 * Stable addon identity: the folder/TOC name, not the display title.
 * @param {object} run
 */
export function addonKey(run) {
  const dir = run.addon?.dir ? path.basename(String(run.addon.dir)) : "";
  return dir || run.addon?.name || run.name;
}

function zipLabel(deploy) {
  const file = deploy?.zip?.file;
  return deploy?.zip?.zipName ?? (file ? path.basename(String(file)) : "—");
}

export function catalogFor(stage, gate) {
  return ERROR_CATALOG[`${stage}/${gate}`] ?? { ...GENERIC_EXPLANATION, title: `${stage}.${gate}: сбой гейта` };
}

/**
 * Release notes are keyed by addon + version, so a release is one stable node
 * that runs, errors and diagnostics can all point at.
 * @param {object} run
 * @returns {string|null}
 */
export function releaseNoteName(run) {
  const version = run?.addon?.version ?? "0.0.0";
  return `${addonKey(run)}-${safeId(version)}`;
}

export function diagnosticNoteName(run, stage) {
  return `${run.id}-${stage}`;
}

/** Wikilink with an optional readable alias; empty targets render as an em dash. */
function wikilink(name, label) {
  if (!name) return "—";
  const target = String(name);
  return label && label !== target ? `[[${target}|${label}]]` : `[[${target}]]`;
}

function linkList(items, empty = "_нет_") {
  return items?.length ? items.join(" · ") : empty;
}

function mergeUnique(existing, ...values) {
  const list = [...(Array.isArray(existing) ? existing : [])];
  for (const value of values) {
    if (value && !list.includes(value)) list.push(value);
  }
  return list;
}

function releaseLabel(run) {
  return `${addonKey(run)} v${run.addon?.version ?? "—"}`;
}

/** True when the run reached the deploy/verify part of the pipeline. */
export function runStateHasRelease(run) {
  return ["deploy", "verify"].some((stage) => ["passed", "skipped"].includes(run?.stages?.[stage]?.status));
}

/** Release node for this run, or null when no release artifact exists yet. */
export function releaseFor(run, artifacts = {}) {
  const name = releaseNoteName(run);
  if (!name) return null;
  if (!artifacts.deploy && !artifacts.verify) return null;
  return { name, version: run.addon?.version ?? "0.0.0", label: releaseLabel(run) };
}

/**
 * Previous/next release of the same addon, ordered by semver (date as tiebreak).
 * Only releases whose note already exists are returned as neighbours, so the
 * generated links never point at a note that `waf document` did not create.
 */
async function releaseChain(vaultDir, run, allRuns = []) {
  const name = releaseNoteName(run);
  if (!name) return { previous: null, next: null };
  const entries = new Map();
  for (const item of allRuns) {
    if (addonKey(item) !== addonKey(run)) continue;
    const itemName = releaseNoteName(item);
    if (!itemName) continue;
    if (itemName !== name) {
      if (!runStateHasRelease(item)) continue;
      if (!(await exists(path.join(vaultDir, VAULT_SECTIONS.releases, `${itemName}.md`)))) continue;
    }
    if (!entries.has(itemName)) entries.set(itemName, item);
  }
  if (!entries.has(name)) entries.set(name, run);
  const ordered = [...entries.entries()].sort((left, right) => {
    const a = left[1].addon?.version;
    const b = right[1].addon?.version;
    if (a && b) {
      try {
        const result = compareSemver(a, b);
        if (result !== 0) return result;
      } catch {
        // Non-semver versions fall through to the date ordering below.
      }
    }
    return String(left[1].createdAt ?? left[1].updatedAt ?? "").localeCompare(String(right[1].createdAt ?? right[1].updatedAt ?? ""));
  });
  const index = ordered.findIndex(([entryName]) => entryName === name);
  return {
    previous: index > 0 ? ordered[index - 1][0] : null,
    next: index >= 0 && index < ordered.length - 1 ? ordered[index + 1][0] : null,
  };
}

/**
 * Split YAML frontmatter from a Markdown note.
 * @param {string} text raw note.
 * @returns {{frontmatter: object, body: string}}
 */
export function splitNote(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { frontmatter: {}, body: text };
  let frontmatter = {};
  try {
    frontmatter = parseYaml(match[1]) ?? {};
  } catch {
    frontmatter = {};
  }
  if (typeof frontmatter !== "object" || Array.isArray(frontmatter)) frontmatter = {};
  return { frontmatter, body: text.slice(match[0].length) };
}

export function joinNote(frontmatter, body) {
  const yamlText = stringifyYaml(frontmatter).trimEnd();
  return `---\n${yamlText}\n---\n\n${body.replace(/^\n+/, "")}`;
}

/** Replace the machine-owned block, preserving everything outside it. */
export function replaceGenerated(body, content) {
  const start = body.indexOf(MARK_START);
  const end = body.indexOf(MARK_END, start + MARK_START.length);
  if (start >= 0 && end >= 0) {
    return `${body.slice(0, start)}${MARK_START}\n${content.trim()}\n${MARK_END}${body.slice(end + MARK_END.length)}`;
  }
  return `${body.trimEnd()}\n\n${MARK_START}\n${content.trim()}\n${MARK_END}\n`;
}

function noteTitle(text, fallback) {
  const match = /^#\s+(.+)$/m.exec(text);
  return match ? match[1].trim() : fallback;
}

/**
 * Collect every gate failure from the current state *and* from stage events.
 * `active` is true when the gate is still failing in the latest attempt.
 * @param {object} run run.json object.
 */
export function collectFailures(run) {
  const failures = new Map();
  const record = (stage, gate, detail, at, active) => {
    const key = `${stage}/${gate}`;
    const entry = failures.get(key) ?? {
      key,
      stage,
      gate,
      detail: "",
      occurrences: 0,
      firstSeen: at ?? null,
      lastSeen: at ?? null,
      active: false,
    };
    entry.occurrences += 1;
    if (detail) entry.detail = oneLine(detail);
    if (at) {
      if (!entry.firstSeen || String(at) < String(entry.firstSeen)) entry.firstSeen = at;
      if (!entry.lastSeen || String(at) > String(entry.lastSeen)) entry.lastSeen = at;
    }
    if (active) entry.active = true;
    failures.set(key, entry);
  };

  for (const [stage, state] of Object.entries(run.stages ?? {})) {
    const gates = state?.gates ?? [];
    for (const gate of gates) {
      if (!gate.ok) record(stage, gate.id, gate.detail, gate.at ?? state.finishedAt, true);
    }
    if ((state?.status === "failed" || state?.status === "blocked") && state?.notes && !gates.some((gate) => !gate.ok)) {
      record(stage, "stage", state.notes, state.finishedAt, true);
    }
  }

  for (const event of run.events ?? []) {
    if (event.type !== "stage.failed" && event.type !== "stage.blocked") continue;
    const stage = String(event.detail ?? "").trim().split(/\s+/)[0];
    if (!stage) continue;
    const gates = event.data?.gates ?? [];
    for (const gate of gates) {
      if (!gate.ok) record(stage, gate.id, gate.detail, event.at, false);
    }
  }

  return [...failures.values()].sort((a, b) => `${a.stage}/${a.gate}`.localeCompare(`${b.stage}/${b.gate}`));
}

const FOLDER_README = {
  runs: [
    "Прогоны",
    "Один файл = один прогон (`runs/<id>/run.json`). Имя файла — id прогона.",
    "Внутри: замысел, must-have, таблица стадий, решение, релиз, ошибки и диагностика — всё ссылками.",
    "Не складывать сюда несколько прогонов и не переименовывать заметки: на них ссылаются ошибки и релизы.",
  ],
  addons: [
    "Аддоны",
    "Один файл = один аддон (имя папки/TOC). Имя файла — имя аддона; это хаб аддона.",
    "Внутри: repo, CurseForge, прогоны, релизы, диагностика и ошибки — с обратными ссылками.",
    "История версий — таблицей; не копировать сюда README аддона.",
  ],
  errors: [
    "Ошибки",
    "Одна ошибка = одна заметка. Имя: `ERR-<stage>-<gate>.md`; меняется только через переименование с обновлением ссылок.",
    "Структура: симптом → контекст → причина → исправление → проверка → профилактика → где встречался.",
    "В каждой строке «Встречался в» — прогон, аддон, релиз и диагностика; это слой против повторной диагностики.",
  ],
  diagnostics: [
    "Диагностика",
    "Одна заметка = один прогон + одна стадия. Имя: `<run-id>-<stage>.md`.",
    "Внутри: связи с прогоном, аддоном, релизом и ошибками, что проверяли, команды, результат, вывод, «Не повторять».",
    "Не сваливать сюда логи всех стадий и не хранить сырые дампы.",
  ],
  patterns: [
    "Паттерны",
    "Один файл = один переиспользуемый приём или ловушка Forever API.",
    "Пишется вручную, когда ошибка повторяется в разных аддонах и заслуживает рецепта, а не разовой заметки.",
    "Ссылайся на error-заметки, не дублируй их содержимое.",
  ],
  releases: [
    "Релизы",
    "Один файл = один релиз аддона. Имя: `<Addon>-<version>.md`.",
    "Внутри: прогон, аддон, предыдущий/следующий релиз, GitHub/CurseForge URL, zip, verify, ошибки, диагностика и changelog.",
    "Не дублировать сюда deploy.json целиком.",
  ],
};

const TEMPLATES = {
  "Error.md": `---
type: error
id: ERR-{{stage}}-{{gate}}
stage: {{stage}}
gate: {{gate}}
state: open
severity: medium
first_seen: {{date:YYYY-MM-DD}}
last_seen: {{date:YYYY-MM-DD}}
runs_seen: 0
addons: []
releases: []
diagnostics: []
tags:
  - waf/error
  - waf/stage/{{stage}}
---

# ERR-{{stage}}-{{gate}} — {{title}}

## Симптом

## Контекст

- Стадия:
- Гейт:
- Прогон:

## Причина

## Исправление

## Проверка

## Профилактика

## Встречался в
`,
  "Diagnostic.md": `---
type: diagnostic
run: {{run}}
stage: {{stage}}
addon:
release:
errors: []
result: {{result}}
updated: {{date:YYYY-MM-DD}}
tags:
  - waf/diagnostic
  - waf/stage/{{stage}}
---

# {{run}} — {{stage}}

<!-- waf:start -->
<!-- waf:end -->

## Заметки
`,
  "Run.md": `---
type: run
id: {{id}}
addon: {{addon}}
version: {{version}}
release:
errors: []
status: {{status}}
created: {{date:YYYY-MM-DD}}
updated: {{date:YYYY-MM-DD}}
tags:
  - waf/run
---

# {{id}} — {{addon}}

<!-- waf:start -->
<!-- waf:end -->

## Заметки
`,
  "Addon.md": `---
type: addon
name: {{name}}
title: {{name}}
repo:
curse_project:
latest_version:
tags:
  - waf/addon
---

# {{name}}

<!-- waf:start -->
<!-- waf:end -->

## Заметки
`,
  "Release.md": `---
type: release
addon: {{addon}}
version: {{version}}
run: {{run}}
previous:
errors: []
diagnostics: []
live: false
tags:
  - waf/release
---

# {{addon}} {{version}}

<!-- waf:start -->
<!-- waf:end -->

## Заметки
`,
  "Pattern.md": `---
type: pattern
tags:
  - waf/pattern
updated: {{date:YYYY-MM-DD}}
---

# {{title}}

## Когда применять

## Рецепт

## Проверка

## Связанные ошибки
`,
};

/**
 * Create the vault skeleton. Never overwrites an existing note.
 * @param {string} [vaultDir]
 * @returns {Promise<{dir: string, created: string[]}>}
 */
export async function ensureVault(vaultDir = VAULT_DIR) {
  const dir = path.resolve(vaultDir);
  const created = [];
  const create = async (file, content) => {
    if (await exists(file)) return;
    await writeText(file, content);
    created.push(relPosix(dir, file));
  };

  await ensureDir(dir);
  for (const section of Object.values(VAULT_SECTIONS)) await ensureDir(path.join(dir, section));

  await create(
    path.join(dir, "Home.md"),
    `---\ntype: home\ntags:\n  - waf/vault\n---\n\n# База знаний wow-addon-factory\n\nVault описывает прогоны, аддоны, релизы, диагностику и ошибки фабрики. Открывается как папка в Obsidian.\n\n## Правила\n\n- Одна ошибка = одна заметка в \`30-Errors\`.\n- Одна диагностика = одна заметка на прогон и стадию в \`40-Diagnostics\`.\n- Сгенерированные блоки не редактируются вручную: их перезаписывает \`waf document\`.\n- Перед повторным сканированием: \`waf knowledge \"<симптом>\"\`.\n\n## Как связаны заметки\n\n- Прогон → аддон, релиз, ошибки, диагностика.\n- Релиз → прогон, аддон, предыдущий/следующий релиз, ошибки и диагностика.\n- Ошибка → все прогоны, релизы и диагностика, где встречалась.\n- Диагностика → прогон, аддон, релиз и ошибки стадии.\n- Аддон — хаб: прогоны, релизы, ошибки, диагностика.\n\n## Навигация\n\n- [[10-Runs/_Runs|Прогоны]]\n- [[20-Addons/_Addons|Аддоны]]\n- [[30-Errors/_Errors|Ошибки]]\n- [[40-Diagnostics/_Diagnostics|Диагностика]]\n- [[50-Patterns/_Patterns|Паттерны]]\n- [[60-Releases/_Releases|Релизы]]\n\n${MARK_START}\n${MARK_END}\n`,
  );

  for (const [key, [title, what, naming, rule]] of Object.entries(FOLDER_README)) {
    await create(
      path.join(dir, VAULT_SECTIONS[key], "_README.md"),
      `# ${title}\n\n${what}\n\n- Имя: ${naming}\n- Правило: ${rule}\n`,
    );
  }

  await create(
    path.join(dir, VAULT_SECTIONS.templates, "_README.md"),
    "# Шаблоны\n\nObsidian Templates: вставь шаблон и замени `{{...}}`. Сгенерированные заметки создаются автоматически, шаблоны нужны для ручных.\n",
  );

  for (const [name, content] of Object.entries(TEMPLATES)) {
    await create(path.join(dir, VAULT_SECTIONS.templates, name), content);
  }

  return { dir, created };
}

function renderErrorOccurrence(failure, run, context = {}) {
  const attempts = failure.occurrences > 1 ? `, attempts: ${failure.occurrences}` : "";
  const links = [];
  if (context.addon) links.push(wikilink(context.addon));
  if (context.release) links.push(wikilink(context.release.name, context.release.label));
  if (context.diagnostic) links.push(wikilink(context.diagnostic, failure.stage));
  return `- [[${run.id}]] — \`${failure.stage}\` / \`${failure.gate}\`: ${oneLine(failure.detail, 160)} (${dateOnly(failure.lastSeen)}${attempts})${links.length ? ` · ${links.join(" · ")}` : ""}`;
}

function upsertOccurrence(body, failure, run, context = {}) {
  const heading = "## Встречался в";
  if (!body.includes(heading)) {
    return `${body.trimEnd()}\n\n${heading}\n\n${renderErrorOccurrence(failure, run, context)}\n`;
  }
  const start = body.indexOf(heading);
  const after = body.indexOf("\n## ", start + heading.length);
  const section = body.slice(start, after < 0 ? body.length : after);
  const runLink = `[[${run.id}]]`;
  const existing = section.split("\n").findIndex((line) => line.includes(runLink));
  let nextSection;
  if (existing >= 0) {
    const lines = section.split("\n");
    lines[existing] = renderErrorOccurrence(failure, run, context);
    nextSection = lines.join("\n");
  } else {
    nextSection = `${section.trimEnd()}\n${renderErrorOccurrence(failure, run, context)}\n`;
  }
  return `${body.slice(0, start)}${nextSection}${after < 0 ? "" : body.slice(after)}`;
}

function countOccurrences(body) {
  const start = body.indexOf("## Встречался в");
  if (start < 0) return 0;
  const after = body.indexOf("\n## ", start + 1);
  const section = body.slice(start, after < 0 ? body.length : after);
  return section.split("\n").filter((line) => /^- \[\[/.test(line.trim())).length;
}

function renderErrorLinks(failure, context = {}) {
  return `## Связи

- Аддон: ${wikilink(context.addon)}
- Релиз: ${context.release ? wikilink(context.release.name, context.release.label) : "—"}
- Диагностика: ${context.diagnostic ? wikilink(context.diagnostic, failure.stage) : "—"}`;
}

function upsertLinksBlock(body, section) {
  const start = body.indexOf("## Связи");
  if (start >= 0) {
    const after = body.indexOf("\n## ", start + "## Связи".length);
    const end = after < 0 ? body.length : after + 1;
    return `${body.slice(0, start)}${section}\n\n${body.slice(end)}`;
  }
  const anchor = body.indexOf("## Встречался в");
  if (anchor < 0) return `${body.replace(/\s+$/, "")}\n\n${section}\n`;
  return `${body.slice(0, anchor)}${section}\n\n${body.slice(anchor)}`;
}

function renderErrorBody({ id, failure, catalog, run, context = {} }) {
  const cause = catalog.cause;
  const fix = catalog.fix;
  return `# ${id} — ${catalog.title}

## Симптом

\`${oneLine(failure.detail, 220) || "гейт вернул FAIL"}\` — гейт \`${failure.stage}.${failure.gate}\`.

## Контекст

- Стадия: \`${failure.stage}\`
- Гейт: \`${failure.gate}\`
- Severity: ${catalog.severity}
- Впервые: ${dateOnly(failure.firstSeen)}
- Последний раз: ${dateOnly(failure.lastSeen)}

## Причина

${cause}

## Исправление

${fix}

## Проверка

${catalog.verify}

## Профилактика

${catalog.prevention}

${renderErrorLinks(failure, context)}

## Встречался в

${renderErrorOccurrence(failure, run, context)}
`;
}

async function upsertErrorNote(vaultDir, failure, run, context = {}) {
  const id = errorIdFor(failure.stage, failure.gate);
  const file = path.join(vaultDir, VAULT_SECTIONS.errors, `${id}.md`);
  const catalog = catalogFor(failure.stage, failure.gate);
  const existing = await readTextIfExists(file);
  const now = dateOnly(run.updatedAt ?? nowIso());
  const state = failure.active ? "open" : "observed";

  if (!existing) {
    const frontmatter = {
      type: "error",
      id,
      stage: failure.stage,
      gate: failure.gate,
      state,
      severity: catalog.severity,
      first_seen: dateOnly(failure.firstSeen),
      last_seen: dateOnly(failure.lastSeen),
      last_run: run.id,
      runs_seen: 1,
      addons: context.addon ? [context.addon] : [],
      releases: context.release ? [context.release.name] : [],
      diagnostics: context.diagnostic ? [context.diagnostic] : [],
      tags: ["waf/error", `waf/stage/${failure.stage}`],
    };
    await writeText(file, joinNote(frontmatter, renderErrorBody({ id, failure, catalog, run, context })));
    return { id, file, title: catalog.title, state, active: failure.active };
  }

  const { frontmatter, body } = splitNote(existing);
  let nextBody = body;
  // Fill sections that were placeholders only when the catalog now knows the answer.
  if (nextBody.includes("Не установлена") || nextBody.includes("<!-- waf:todo")) {
    nextBody = renderErrorBody({ id, failure, catalog, run, context });
  }
  nextBody = upsertLinksBlock(nextBody, renderErrorLinks(failure, context));
  nextBody = upsertOccurrence(nextBody, failure, run, context);
  const merged = {
    ...frontmatter,
    type: "error",
    id,
    stage: failure.stage,
    gate: failure.gate,
    state,
    severity: frontmatter.severity ?? catalog.severity,
    first_seen: frontmatter.first_seen ?? dateOnly(failure.firstSeen),
    last_seen: now,
    last_run: run.id,
    runs_seen: countOccurrences(nextBody),
    addons: mergeUnique(frontmatter.addons, context.addon),
    releases: mergeUnique(frontmatter.releases, context.release?.name),
    diagnostics: mergeUnique(frontmatter.diagnostics, context.diagnostic),
    tags: [...new Set([...(Array.isArray(frontmatter.tags) ? frontmatter.tags : []), "waf/error", `waf/stage/${failure.stage}`])],
  };
  await writeText(file, joinNote(merged, nextBody));
  return { id, file, title: noteTitle(nextBody, id), state, active: failure.active };
}

async function upsertGeneratedNote(file, frontmatter, title, generated, manual = "## Заметки\n") {
  const existing = await readTextIfExists(file);
  if (!existing) {
    const body = `# ${title}\n\n${MARK_START}\n${generated.trim()}\n${MARK_END}\n\n${manual}`;
    await writeText(file, joinNote(frontmatter, body));
    return file;
  }
  const { frontmatter: old, body } = splitNote(existing);
  const merged = { ...old, ...frontmatter };
  const nextBody = replaceGenerated(body, generated);
  await writeText(file, joinNote(merged, nextBody));
  return file;
}

function stageTable(run) {
  const rows = Object.entries(run.stages ?? {}).map(([stage, state]) => {
    const failed = (state.gates ?? []).filter((gate) => !gate.ok).length;
    return `| ${stage} | ${state.status} | ${state.attempts ?? 0} | ${failed} |`;
  });
  return ["| Стадия | Статус | Попытки | Провалено гейтов |", "|---|---|---|---|", ...rows].join("\n");
}

async function readArtifacts(runDir) {
  if (!runDir) return {};
  const names = ["analysis", "deploy", "verify", "version", "test", "research", "develop"];
  const entries = await Promise.all(names.map(async (name) => [name, await readJsonIfExists(path.join(runDir, `${name}.json`))]));
  return Object.fromEntries(entries.filter(([, value]) => value));
}

function renderRunGenerated(run, artifacts, failures, diagnostics, context = {}) {
  const spec = run.featureSpec ?? {};
  const addon = context.addon ?? addonKey(run);
  const lines = ["## Замысел", "", spec.description || run.goal || "_не заполнено_", ""];

  if ((spec.mustHave ?? []).length) {
    lines.push("### Must-have", "", ...spec.mustHave.map((item) => `- [ ] ${item}`), "");
  }
  if ((spec.niceToHave ?? []).length) {
    lines.push("### Nice-to-have", "", ...spec.niceToHave.map((item) => `- [ ] ${item}`), "");
  }

  lines.push(
    "## Связи",
    "",
    `- Аддон: ${wikilink(addon)}`,
    `- Релиз: ${context.release ? wikilink(context.release.name, context.release.label) : "_ещё нет_"}`,
    "",
  );

  lines.push("## Стадии", "", stageTable(run), "");

  const analysis = artifacts.analysis;
  if (analysis) {
    lines.push(
      "## Решение",
      "",
      `- decision: \`${analysis.decision}\``,
      `- primary: ${analysis.primary?.name ?? "—"}${analysis.primary?.url ? ` (${analysis.primary.url})` : ""}`,
      `- rationale: ${oneLine((analysis.rationale ?? [])[0] ?? "", 300) || "—"}`,
      "",
    );
  }

  const deploy = artifacts.deploy;
  const verify = artifacts.verify;
  if (context.release || deploy || verify) {
    lines.push("## Релиз", "");
    if (context.release) lines.push(`- Заметка: ${wikilink(context.release.name, context.release.label)}`);
    lines.push(
      `- version: \`${run.addon?.version ?? "—"}\``,
      `- GitHub: ${deploy?.github?.repoUrl ?? "—"}`,
      `- CurseForge: ${deploy?.curseforge?.projectUrl ?? "—"}`,
      `- zip: \`${zipLabel(deploy)}\``,
      `- verify: ${verify ? `${verify.zip?.entries ?? 0} entries, Interface ${(verify.zip?.interface ?? []).join(", ") || "—"}` : "—"}`,
      "",
    );
  }

  lines.push("## Ошибки", "");
  lines.push(failures.length ? failures.map((failure) => `- [[${errorIdFor(failure.stage, failure.gate)}]] — \`${failure.stage}/${failure.gate}\`${failure.active ? " · **open**" : " · observed"}`).join("\n") : "_нет_", "");

  lines.push("## Диагностика", "");
  if (diagnostics.length) {
    lines.push("| Стадия | Результат | Попытки | Заметка |", "|---|---|---|---|");
    for (const item of diagnostics) {
      const state = run.stages?.[item.stage] ?? {};
      lines.push(`| ${item.stage} | ${state.status ?? "—"} | ${state.attempts ?? 0} | ${wikilink(path.basename(item.file, ".md"), item.stage)} |`);
    }
    lines.push("");
  } else {
    lines.push("_нет_", "");
  }

  return lines.join("\n");
}

async function upsertRunNote(vaultDir, run, artifacts, failures, diagnostics, context = {}) {
  const file = path.join(vaultDir, VAULT_SECTIONS.runs, `${run.id}.md`);
  const frontmatter = {
    type: "run",
    id: run.id,
    addon: run.addon?.name ?? run.name,
    version: run.addon?.version ?? "—",
    release: context.release?.name ?? null,
    errors: failures.map((failure) => errorIdFor(failure.stage, failure.gate)),
    status: run.status,
    created: dateOnly(run.createdAt),
    updated: dateOnly(run.updatedAt),
    tags: ["waf/run"],
  };
  await upsertGeneratedNote(
    file,
    frontmatter,
    `${run.id} — ${run.addon?.name ?? run.name}`,
    renderRunGenerated(run, artifacts, failures, diagnostics, context),
  );
  return file;
}

async function errorsForAddon(vaultDir, addon, runIds) {
  const notes = await loadNotes(vaultDir, VAULT_SECTIONS.errors);
  const result = [];
  for (const note of notes) {
    const addons = Array.isArray(note.frontmatter.addons) ? note.frontmatter.addons : [];
    const mentioned = runIds.some((id) => note.text.includes(`[[${id}]]`));
    if (!addons.includes(addon) && !mentioned) continue;
    result.push({
      id: note.frontmatter.id ?? path.basename(note.name, ".md"),
      state: note.frontmatter.state ?? "observed",
      active: note.frontmatter.state === "open",
      severity: note.frontmatter.severity ?? "—",
      last_seen: note.frontmatter.last_seen ?? "—",
    });
  }
  return result.sort(
    (a, b) => Number(b.active) - Number(a.active) || String(b.last_seen).localeCompare(String(a.last_seen)) || a.id.localeCompare(b.id),
  );
}

async function releasesForAddon(vaultDir, related) {
  const map = new Map();
  for (const item of related) {
    if (!runStateHasRelease(item)) continue;
    const name = releaseNoteName(item);
    if (!name) continue;
    if (!(await exists(path.join(vaultDir, VAULT_SECTIONS.releases, `${name}.md`)))) continue;
    if (!map.has(name)) {
      map.set(name, { name, version: item.addon?.version ?? "—", run: item.id, updated: item.updatedAt });
    }
  }
  return [...map.values()].sort((a, b) => {
    try {
      const result = compareSemver(a.version, b.version);
      if (result !== 0) return -result;
    } catch {
      // Fall through to date ordering.
    }
    return String(b.updated ?? "").localeCompare(String(a.updated ?? ""));
  });
}

async function diagnosticsForAddon(vaultDir, related) {
  const map = new Map();
  for (const item of related) {
    for (const [stage, state] of stagesToDocument(item)) {
      const name = diagnosticNoteName(item, stage);
      if (map.has(name)) continue;
      if (!(await exists(path.join(vaultDir, VAULT_SECTIONS.diagnostics, `${name}.md`)))) continue;
      map.set(name, {
        name,
        run: item.id,
        stage,
        status: state.status ?? "—",
        attempts: state.attempts ?? 0,
        updated: item.updatedAt,
      });
    }
  }
  return [...map.values()].sort((a, b) => String(b.updated ?? "").localeCompare(String(a.updated ?? "")));
}

function renderAddonGenerated(run, related, releases, diagnostics, errors) {
  const addon = run.addon ?? {};
  const lines = [
    "## Обзор",
    "",
    `- Каталог: \`${addon.dir ?? "—"}\``,
    `- GitHub: ${addon.repo ?? "—"}`,
    `- CurseForge project: ${addon.curseProjectId ?? "—"}`,
    `- Текущая версия: \`${addon.version ?? "—"}\``,
    "",
    "## Прогоны",
    "",
    "| Прогон | Версия | Статус | Обновлён |",
    "|---|---|---|---|",
    ...related.map((item) => `| ${wikilink(item.id)} | ${item.addon?.version ?? "—"} | ${item.status ?? "—"} | ${dateOnly(item.updatedAt)} |`),
    "",
    "## Релизы",
    "",
  ];
  if (releases.length) {
    lines.push("| Релиз | Версия | Прогон | Обновлён |", "|---|---|---|---|");
    for (const release of releases) {
      lines.push(`| ${wikilink(release.name, `${addonKey(run)} ${release.version}`)} | ${release.version} | ${wikilink(release.run)} | ${dateOnly(release.updated)} |`);
    }
  } else {
    lines.push("_Релизов пока нет._");
  }
  lines.push("", "## Диагностика", "");
  if (diagnostics.length) {
    lines.push("| Заметка | Прогон | Стадия | Результат |", "|---|---|---|---|");
    for (const diagnostic of diagnostics) {
      lines.push(`| ${wikilink(diagnostic.name, diagnostic.stage)} | ${wikilink(diagnostic.run)} | ${diagnostic.stage} | ${diagnostic.status} |`);
    }
  } else {
    lines.push("_Диагностики пока нет._");
  }
  lines.push("", "## Ошибки", "");
  lines.push(
    errors.length
      ? errors.map((error) => `- ${wikilink(error.id)} — ${error.state}, severity: ${error.severity}, последний раз: ${error.last_seen}`).join("\n")
      : "_Ошибок не зафиксировано._",
    "",
  );
  return lines.join("\n");
}

async function upsertAddonNote(vaultDir, run, allRuns) {
  const name = addonKey(run);
  const display = run.addon?.title ?? run.addon?.name ?? run.name;
  const file = path.join(vaultDir, VAULT_SECTIONS.addons, `${name}.md`);
  // Link only runs that actually have a note in this vault; a custom or partial
  // vault must not point at `10-Runs/<id>.md` files that were never generated.
  const related = [];
  for (const item of allRuns) {
    if (addonKey(item) !== name) continue;
    if (item.id === run.id || (await exists(path.join(vaultDir, VAULT_SECTIONS.runs, `${item.id}.md`)))) {
      related.push(item);
    }
  }
  const [releases, diagnostics, errors] = await Promise.all([
    releasesForAddon(vaultDir, related),
    diagnosticsForAddon(vaultDir, related),
    errorsForAddon(vaultDir, name, related.map((item) => item.id)),
  ]);
  const frontmatter = {
    type: "addon",
    name,
    title: display,
    repo: run.addon?.repo ?? null,
    curse_project: run.addon?.curseProjectId ?? null,
    latest_version: run.addon?.version ?? null,
    runs: related.map((item) => item.id),
    releases: releases.map((release) => release.name),
    errors: errors.map((error) => error.id),
    tags: ["waf/addon"],
  };
  await upsertGeneratedNote(file, frontmatter, display, renderAddonGenerated(run, related, releases, diagnostics, errors));
  return file;
}

async function changelogExcerpt(run, runDir) {
  const addonRoot = run.addon?.dir ? path.resolve(ROOT, run.addon.dir) : null;
  if (!addonRoot) return "";
  const file = path.join(addonRoot, "CHANGELOG.md");
  const text = await readTextIfExists(file);
  if (!text) return "";
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+\[/.test(line));
  if (start < 0) return "";
  const next = lines.findIndex((line, index) => index > start && /^##\s+\[/.test(line));
  const excerpt = lines.slice(start, next < 0 ? start + 16 : Math.min(next, start + 16)).join("\n").trim();
  return excerpt;
}

function renderReleaseGenerated(run, artifacts, changelog, deploy, context = {}) {
  const verify = artifacts.verify;
  const addon = context.addon ?? addonKey(run);
  const errors = context.errors ?? [];
  const diagnostics = context.diagnostics ?? [];
  const lines = [
    "## Релиз",
    "",
    `- Аддон: ${wikilink(addon)}`,
    `- Прогон: ${wikilink(run.id)}`,
    `- Версия: \`${run.addon?.version ?? "0.0.0"}\``,
    `- Предыдущий релиз: ${context.previous ? wikilink(context.previous) : "—"}`,
    `- Следующий релиз: ${context.next ? wikilink(context.next) : "—"}`,
    `- GitHub: ${deploy?.github?.repoUrl ?? "—"}`,
    `- CurseForge: ${deploy?.curseforge?.projectUrl ?? "—"}`,
    `- zip: \`${zipLabel(deploy)}\``,
    `- live: ${deploy?.live ? "да" : "нет (dry-run)"}`,
    `- verify: ${verify ? `${verify.zip?.entries ?? 0} entries, Interface ${(verify.zip?.interface ?? []).join(", ") || "—"}` : "—"}`,
    "",
    "## Ошибки",
    "",
  ];
  lines.push(
    errors.length
      ? errors.map((failure) => `- ${wikilink(errorIdFor(failure.stage, failure.gate))} — \`${failure.stage}/${failure.gate}\`${failure.active ? " · **open**" : " · observed"}`).join("\n")
      : "_Ошибок в прогоне нет._",
    "",
    "## Диагностика",
    "",
  );
  if (diagnostics.length) {
    lines.push("| Стадия | Результат | Заметка |", "|---|---|---|");
    for (const item of diagnostics) {
      const state = run.stages?.[item.stage] ?? {};
      lines.push(`| ${item.stage} | ${state.status ?? "—"} | ${wikilink(diagnosticNoteName(run, item.stage))} |`);
    }
  } else {
    lines.push("_Диагностики нет._");
  }
  lines.push("");
  if (changelog) lines.push("## Changelog", "", changelog, "");
  return lines.join("\n");
}

async function upsertReleaseNote(vaultDir, run, artifacts, context = {}) {
  const release = releaseFor(run, artifacts);
  if (!release) return [];
  const { failures = [], diagnostics = [], allRuns = [] } = context;
  const chain = await releaseChain(vaultDir, run, allRuns);
  const file = path.join(vaultDir, VAULT_SECTIONS.releases, `${release.name}.md`);
  const frontmatter = {
    type: "release",
    addon: addonKey(run),
    version: release.version,
    run: run.id,
    previous: chain.previous,
    errors: failures.map((failure) => errorIdFor(failure.stage, failure.gate)),
    diagnostics: diagnostics.map((item) => diagnosticNoteName(run, item.stage)),
    live: Boolean(artifacts.deploy?.live),
    updated: dateOnly(run.updatedAt),
    tags: ["waf/release"],
  };
  const changelog = await changelogExcerpt(run, null);
  await upsertGeneratedNote(
    file,
    frontmatter,
    release.label,
    renderReleaseGenerated(run, artifacts, changelog, artifacts.deploy, {
      addon: addonKey(run),
      previous: chain.previous,
      next: chain.next,
      errors: failures,
      diagnostics,
    }),
  );
  return [{ file, version: release.version, name: release.name }];
}

function renderDiagnosticGenerated(run, stage, state, history = [], context = {}) {
  const gates = state.gates ?? [];
  const rows = gates.length
    ? gates.map((gate) => `| ${gate.id} | ${gate.ok ? "PASS" : "FAIL"} | ${cell(gate.detail)} |`)
    : ["| — | — | гейтов нет |"];
  const failures = gates.filter((gate) => !gate.ok);
  const stageErrors = context.errors ?? [];
  const currentIds = new Set(failures.map((gate) => gate.id));
  const resolved = history.filter((item) => !currentIds.has(item.gate) && item.gate && item.gate !== "stage");
  const commands = `waf ${stage} ${run.id}`;
  const verdict = state.status === "passed" || state.status === "skipped"
    ? "Стадия прошла. Повторное сканирование не требуется, пока входные артефакты и код не изменились."
    : `Стадия не прошла (${state.status}). Причина — в гейтах ниже и в error-заметках прогона.`;
  return [
    "## Связи",
    "",
    `- Прогон: ${wikilink(run.id)}`,
    `- Аддон: ${wikilink(context.addon ?? addonKey(run))}`,
    `- Релиз: ${context.release ? wikilink(context.release.name, context.release.label) : "_ещё не опубликован_"}`,
    `- Ошибки: ${stageErrors.length ? stageErrors.map((failure) => wikilink(errorIdFor(failure.stage, failure.gate))).join(" · ") : "_нет_"}`,
    "",
    "## Что проверяли",
    "",
    "| Гейт | Результат | Детали |",
    "|---|---|---|",
    ...rows,
    "",
    "## Команды",
    "",
    `\`${commands}\`` + (stage === "deploy" ? " — dry-run/live определяются флагами; см. `deploy.json`." : ""),
    "",
    "## Результат",
    "",
    `- status: \`${state.status}\``,
    `- attempts: ${state.attempts ?? 0}`,
    `- artifact: \`${state.artifact ?? "—"}\``,
    failureSummary(failures),
    "",
    "## Вывод",
    "",
    verdict,
    "",
    ...(resolved.length
      ? [
          "## История",
          "",
          "| Гейт | Когда | Детали |",
          "|---|---|---|",
          ...resolved.map((item) => `| ${item.gate} | ${dateOnly(item.lastSeen)} | ${cell(item.detail)} |`),
          "",
          ...resolved.map((item) => `- \`${item.gate}\` уже исправлялся ${dateOnly(item.lastSeen)}: ${cell(item.detail)} — заново не диагностировать.`),
          "",
        ]
      : []),
    "## Не повторять",
    "",
    ...(failures.length
      ? failures.map((gate) => `- \`${gate.id}\`: уже проверено ${dateOnly(gate.at)} — ${cell(gate.detail)}`)
      : [`- Все гейты стадии проверены ${dateOnly(state.finishedAt)}; повторять без изменения артефактов не нужно.`]),
    "",
  ].join("\n");
}

function failureSummary(failures) {
  return failures.length ? `- failed gates: ${failures.map((gate) => `\`${gate.id}\``).join(", ")}` : "- failed gates: нет";
}

async function upsertDiagnosticNote(vaultDir, run, stage, state, history = [], context = {}) {
  const name = diagnosticNoteName(run, stage);
  const file = path.join(vaultDir, VAULT_SECTIONS.diagnostics, `${name}.md`);
  const stageErrors = context.errors ?? [];
  const frontmatter = {
    type: "diagnostic",
    run: run.id,
    addon: context.addon ?? addonKey(run),
    release: context.release?.name ?? null,
    stage,
    errors: stageErrors.map((failure) => errorIdFor(failure.stage, failure.gate)),
    result: state.status,
    attempts: state.attempts ?? 0,
    updated: dateOnly(run.updatedAt),
    tags: ["waf/diagnostic", `waf/stage/${stage}`],
  };
  await upsertGeneratedNote(
    file,
    frontmatter,
    `${run.id} — ${stage}`,
    renderDiagnosticGenerated(run, stage, state, history, { ...context, errors: stageErrors }),
    "## Заметки\n",
  );
  return { stage, file, name };
}

async function loadNotes(vaultDir, section) {
  const files = (await walk(path.join(vaultDir, section))).filter(
    (entry) => entry.name.endsWith(".md") && !entry.name.startsWith("_"),
  );
  const notes = [];
  for (const entry of files) {
    const text = await readTextIfExists(entry.full);
    if (!text) continue;
    const { frontmatter, body } = splitNote(text);
    notes.push({
      file: entry.full,
      name: entry.name,
      frontmatter,
      title: noteTitle(body, entry.name.replace(/\.md$/, "")),
      text,
    });
  }
  return notes;
}

function table(headers, rows) {
  return [`| ${headers.join(" | ")} |`, `|${headers.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.join(" | ")} |`)].join("\n");
}

async function writeIndex(vaultDir, section, title, headers, rows, intro) {
  const [name] = SECTION_INDEX[section];
  const file = path.join(vaultDir, VAULT_SECTIONS[section], name);
  const content = `# ${title}\n\n${intro}\n\n${MARK_START}\n${table(headers, rows)}\n${MARK_END}\n`;
  const existing = await readTextIfExists(file);
  const body = existing ? splitNote(existing).body : `# ${title}\n\n${intro}\n`;
  await writeText(file, joinNote({ type: "index", section }, replaceGenerated(body, table(headers, rows))));
  return file;
}

async function rebuildIndexes(vaultDir) {
  const [runs, addons, errors, diagnostics, releases, patterns] = await Promise.all([
    loadNotes(vaultDir, VAULT_SECTIONS.runs),
    loadNotes(vaultDir, VAULT_SECTIONS.addons),
    loadNotes(vaultDir, VAULT_SECTIONS.errors),
    loadNotes(vaultDir, VAULT_SECTIONS.diagnostics),
    loadNotes(vaultDir, VAULT_SECTIONS.releases),
    loadNotes(vaultDir, VAULT_SECTIONS.patterns),
  ]);

  const files = [];
  files.push(
    await writeIndex(
      vaultDir,
      "runs",
      "Прогоны",
      ["Прогон", "Аддон", "Версия", "Статус", "Релиз", "Обновлён"],
      runs
        .sort((a, b) => String(b.frontmatter.updated ?? "").localeCompare(String(a.frontmatter.updated ?? "")))
        .map((note) => [`[[${note.frontmatter.id ?? path.basename(note.name, ".md")}]]`, note.frontmatter.addon ?? "—", note.frontmatter.version ?? "—", note.frontmatter.status ?? "—", note.frontmatter.release ? wikilink(note.frontmatter.release) : "—", note.frontmatter.updated ?? "—"]),
      "Один прогон = одна заметка. Полные гейты и артефакты — в `runs/<id>/`.",
    ),
  );
  files.push(
    await writeIndex(
      vaultDir,
      "addons",
      "Аддоны",
      ["Аддон", "Версия", "Прогонов", "Релизов", "Ошибок", "GitHub"],
      addons
        .sort((a, b) => String(a.frontmatter.name ?? "").localeCompare(String(b.frontmatter.name ?? "")))
        .map((note) => [`[[${note.frontmatter.name ?? path.basename(note.name, ".md")}]]`, note.frontmatter.latest_version ?? "—", (note.frontmatter.runs ?? []).length, (note.frontmatter.releases ?? []).length, (note.frontmatter.errors ?? []).length, note.frontmatter.repo ?? "—"]),
      "Один аддон = одна заметка-хаб; прогоны, релизы, ошибки и диагностика внутри.",
    ),
  );
  files.push(
    await writeIndex(
      vaultDir,
      "errors",
      "Ошибки",
      ["Ошибка", "Стадия/гейт", "Состояние", "Прогонов", "Аддонов", "Последний раз"],
      errors
        .sort((a, b) => String(a.frontmatter.id ?? "").localeCompare(String(b.frontmatter.id ?? "")))
        .map((note) => [`[[${note.frontmatter.id ?? path.basename(note.name, ".md")}]]`, `${note.frontmatter.stage ?? "—"}/${note.frontmatter.gate ?? "—"}`, note.frontmatter.state ?? "—", note.frontmatter.runs_seen ?? 0, (note.frontmatter.addons ?? []).length, note.frontmatter.last_seen ?? "—"]),
      "Одна ошибка = одна заметка. Перед диагностикой — `waf knowledge \"<симптом>\"`.",
    ),
  );
  files.push(
    await writeIndex(
      vaultDir,
      "diagnostics",
      "Диагностика",
      ["Заметка", "Прогон", "Стадия", "Результат", "Релиз", "Обновлён"],
      diagnostics
        .sort((a, b) => String(b.frontmatter.updated ?? "").localeCompare(String(a.frontmatter.updated ?? "")))
        .map((note) => [`[[${path.basename(note.name, ".md")}]]`, note.frontmatter.run ? wikilink(note.frontmatter.run) : "—", note.frontmatter.stage ?? "—", note.frontmatter.result ?? "—", note.frontmatter.release ? wikilink(note.frontmatter.release) : "—", note.frontmatter.updated ?? "—"]),
      "Одна заметка = прогон + стадия. Раздел «Не повторять» фиксирует уже проверенное.",
    ),
  );
  files.push(
    await writeIndex(
      vaultDir,
      "releases",
      "Релизы",
      ["Релиз", "Аддон", "Версия", "Прогон", "Ошибок", "Live", "Обновлён"],
      releases
        .sort((a, b) => String(b.frontmatter.updated ?? "").localeCompare(String(a.frontmatter.updated ?? "")))
        .map((note) => [`[[${path.basename(note.name, ".md")}]]`, note.frontmatter.addon ?? "—", note.frontmatter.version ?? "—", note.frontmatter.run ? wikilink(note.frontmatter.run) : "—", (note.frontmatter.errors ?? []).length, note.frontmatter.live ? "да" : "нет", note.frontmatter.updated ?? "—"]),
      "Один релиз = одна заметка; прогон, ошибки, диагностика и соседние релизы внутри.",
    ),
  );
  files.push(
    await writeIndex(
      vaultDir,
      "patterns",
      "Паттерны",
      ["Паттерн", "Обновлён"],
      patterns
        .sort((a, b) => String(a.frontmatter.updated ?? "").localeCompare(String(b.frontmatter.updated ?? "")))
        .map((note) => [`[[${path.basename(note.name, ".md")}]]`, note.frontmatter.updated ?? "—"]),
      "Один паттерн = одна заметка; пишется вручную для повторяющихся ловушек.",
    ),
  );

  return {
    files,
    counts: {
      runs: runs.length,
      addons: addons.length,
      errors: errors.length,
      diagnostics: diagnostics.length,
      releases: releases.length,
      patterns: patterns.length,
    },
  };
}

async function updateHome(vaultDir, counts) {
  const file = path.join(vaultDir, "Home.md");
  const [errors, releases, runs] = await Promise.all([
    loadNotes(vaultDir, VAULT_SECTIONS.errors),
    loadNotes(vaultDir, VAULT_SECTIONS.releases),
    loadNotes(vaultDir, VAULT_SECTIONS.runs),
  ]);
  const openErrors = errors
    .filter((note) => note.frontmatter.state === "open")
    .sort((a, b) => String(b.frontmatter.last_seen ?? "").localeCompare(String(a.frontmatter.last_seen ?? "")))
    .slice(0, 10);
  const latestReleases = [...releases]
    .sort((a, b) => String(b.frontmatter.updated ?? "").localeCompare(String(a.frontmatter.updated ?? "")))
    .slice(0, 5);
  const recentRuns = [...runs]
    .sort((a, b) => String(b.frontmatter.updated ?? "").localeCompare(String(a.frontmatter.updated ?? "")))
    .slice(0, 5);

  const generated = [
    `_Обновлено: ${dateOnly()}._`,
    "",
    "## Обзор",
    "",
    table(
      ["Раздел", "Записей"],
      [
        ["Прогоны", counts.runs],
        ["Аддоны", counts.addons],
        ["Ошибки", counts.errors],
        ["Диагностика", counts.diagnostics],
        ["Релизы", counts.releases],
        ["Паттерны", counts.patterns],
      ],
    ),
    "",
    "## Открытые ошибки",
    "",
    openErrors.length
      ? table(
          ["Ошибка", "Стадия/гейт", "Последний раз"],
          openErrors.map((note) => [wikilink(note.frontmatter.id ?? path.basename(note.name, ".md")), `${note.frontmatter.stage ?? "—"}/${note.frontmatter.gate ?? "—"}`, note.frontmatter.last_seen ?? "—"]),
        )
      : "_Открытых ошибок нет._",
    "",
    "## Последние релизы",
    "",
    latestReleases.length
      ? table(
          ["Релиз", "Аддон", "Версия", "Live"],
          latestReleases.map((note) => [wikilink(path.basename(note.name, ".md")), note.frontmatter.addon ?? "—", note.frontmatter.version ?? "—", note.frontmatter.live ? "да" : "нет"]),
        )
      : "_Релизов пока нет._",
    "",
    "## Последние прогоны",
    "",
    recentRuns.length
      ? table(
          ["Прогон", "Аддон", "Версия", "Статус"],
          recentRuns.map((note) => [wikilink(note.frontmatter.id ?? path.basename(note.name, ".md")), note.frontmatter.addon ?? "—", note.frontmatter.version ?? "—", note.frontmatter.status ?? "—"]),
        )
      : "_Прогонов пока нет._",
    "",
    "## Как читать",
    "",
    "- Прогон → аддон, релиз, ошибки, диагностика.",
    "- Релиз → прогон, аддон, предыдущий/следующий релиз, ошибки и диагностика.",
    "- Ошибка → все прогоны, релизы и диагностика, где встречалась.",
    "- Диагностика → прогон, аддон, релиз и ошибки стадии.",
    "- Аддон — хаб: его прогоны, релизы, ошибки и диагностика.",
  ].join("\n");
  const existing = await readTextIfExists(file);
  if (!existing) {
    await writeText(file, joinNote({ type: "home", tags: ["waf/vault"] }, `# База знаний wow-addon-factory\n\n${MARK_START}\n${generated}\n${MARK_END}\n`));
    return file;
  }
  const { frontmatter, body } = splitNote(existing);
  await writeText(file, joinNote(frontmatter, replaceGenerated(body, generated)));
  return file;
}

/**
 * Check wikilinks inside the given generated notes (or the whole vault).
 * @param {string} vaultDir
 * @param {{files?: string[]}} [options]
 * @returns {Promise<{ok: boolean, checked: number, broken: string[]}>}
 */
export async function checkVaultLinks(vaultDir, options = {}) {
  const allFiles = await walk(vaultDir);
  const notes = new Set();
  for (const entry of allFiles) {
    const rel = relPosix(vaultDir, entry.full).replace(/\.md$/, "");
    notes.add(rel);
    notes.add(path.basename(rel));
  }
  const targets = (options.files ?? allFiles.map((entry) => entry.full)).filter((file) => String(file).endsWith(".md"));
  const broken = [];
  let checked = 0;
  for (const file of targets) {
    const text = await readTextIfExists(file);
    if (!text) continue;
    for (const match of text.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
      const target = match[1].trim().replace(/\\/g, "/").replace(/\.md$/, "");
      if (!target) continue;
      checked += 1;
      if (!notes.has(target) && !notes.has(path.basename(target))) {
        broken.push(`${relPosix(vaultDir, file)} -> ${target}`);
      }
    }
  }
  return { ok: broken.length === 0, checked, broken };
}

function snippetAround(text, tokens) {
  const lower = text.toLowerCase();
  let index = -1;
  for (const token of tokens) {
    const found = lower.indexOf(token);
    if (found >= 0 && (index < 0 || found < index)) index = found;
  }
  if (index < 0) return oneLine(text.replace(/^#.*$/m, "").trim(), 160);
  const start = Math.max(0, index - 70);
  const end = Math.min(text.length, index + 140);
  return `${start > 0 ? "…" : ""}${oneLine(text.slice(start, end), 200)}${end < text.length ? "…" : ""}`;
}

/**
 * Search error/diagnostic/pattern/run notes by keywords. This is the first
 * step of any diagnosis: reuse what is already known before scanning again.
 * @param {string} query
 * @param {{vaultDir?: string, limit?: number}} [options]
 * @returns {Promise<Array<{type: string, id: string, title: string, file: string, score: number, snippet: string}>>}
 */
export async function searchKnowledge(query, options = {}) {
  const vaultDir = path.resolve(options.vaultDir ?? VAULT_DIR);
  const limit = Math.max(1, Math.min(100, Number(options.limit ?? 20)));
  const tokens = [...new Set(String(query).toLowerCase().split(/[^\p{L}\p{N}_-]+/u).filter((token) => token.length >= 3))];
  if (!tokens.length) return [];
  if (!(await exists(vaultDir))) return [];

  const sections = [VAULT_SECTIONS.runs, VAULT_SECTIONS.addons, VAULT_SECTIONS.errors, VAULT_SECTIONS.diagnostics, VAULT_SECTIONS.patterns, VAULT_SECTIONS.releases];
  const results = [];
  for (const section of sections) {
    for (const entry of await walk(path.join(vaultDir, section))) {
      if (!entry.name.endsWith(".md") || entry.name.startsWith("_")) continue;
      const text = await readTextIfExists(entry.full);
      if (!text) continue;
      const { frontmatter, body } = splitNote(text);
      const cleanBody = body.replaceAll(MARK_START, "").replaceAll(MARK_END, "");
      const haystack = text.toLowerCase();
      const title = noteTitle(body, entry.name.replace(/\.md$/, ""));
      let score = 0;
      for (const token of tokens) {
        const count = haystack.split(token).length - 1;
        if (!count) continue;
        score += Math.min(5, count);
        if (title.toLowerCase().includes(token)) score += 5;
        if ((frontmatter.id ?? "").toLowerCase().includes(token)) score += 5;
      }
      if (score <= 0) continue;
      results.push({
        type: frontmatter.type ?? section,
        id: frontmatter.id ?? path.basename(entry.name, ".md"),
        title,
        file: relPosix(vaultDir, entry.full),
        score,
        snippet: snippetAround(cleanBody, tokens),
      });
    }
  }
  return results.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, limit);
}

async function missingErrorIds(vaultDir, ids) {
  const file = path.join(vaultDir, VAULT_SECTIONS.errors, SECTION_INDEX.errors[0]);
  const text = (await readTextIfExists(file)) ?? "";
  return ids.filter((id) => !text.includes(`[[${id}]]`) && !text.includes(id));
}

/**
 * Stages that deserve a diagnostic note: they ran at least once, or intake
 * recorded gates without a startStage attempt.
 * @param {object} run
 * @returns {Array<[string, object]>}
 */
export function stagesToDocument(run) {
  return Object.entries(run.stages ?? {}).filter(
    ([, state]) => (state?.attempts ?? 0) > 0 || (state?.gates ?? []).length > 0,
  );
}

/**
 * Write/update the whole knowledge vault for one run.
 * @param {object} run run.json object.
 * @param {string} [runDir] directory with the run artifacts.
 * @param {{vaultDir?: string, runs?: object[]}} [options]
 */
export async function writeDocumentation(run, runDir, options = {}) {
  const vaultDir = path.resolve(options.vaultDir ?? process.env.WAF_VAULT_DIR ?? VAULT_DIR);
  const { created } = await ensureVault(vaultDir);
  const artifacts = await readArtifacts(runDir);
  const failures = collectFailures(run);
  const known = failures.length
    ? await searchKnowledge(failures.map((failure) => `${failure.stage} ${failure.gate} ${failure.detail}`).join(" "), { vaultDir, limit: 5 })
    : [];

  const addon = addonKey(run);
  const release = releaseFor(run, artifacts);
  let allRuns = options.runs;
  if (!allRuns) {
    const { listRuns } = await import("./run.mjs");
    allRuns = await listRuns();
  }
  // The current run must be the full run object: listRuns() summaries only keep
  // failed gates, which would make the addon hub drop stages that passed.
  allRuns = [run, ...allRuns.filter((item) => item.id !== run.id)];

  // Diagnostics and errors first: both the release note and the addon hub link
  // to them, so every link target exists before the note that mentions it.
  const diagnostics = [];
  for (const [stage, state] of stagesToDocument(run)) {
    const stageFailures = failures.filter((failure) => failure.stage === stage);
    diagnostics.push(
      await upsertDiagnosticNote(vaultDir, run, stage, state, stageFailures, {
        addon,
        release,
        errors: stageFailures,
      }),
    );
  }

  const diagnosticNames = new Set(diagnostics.map((item) => item.name));
  const errors = [];
  for (const failure of failures) {
    const diagnostic = diagnosticNames.has(diagnosticNoteName(run, failure.stage))
      ? diagnosticNoteName(run, failure.stage)
      : null;
    errors.push(await upsertErrorNote(vaultDir, failure, run, { addon, release, diagnostic }));
  }

  const runFile = await upsertRunNote(vaultDir, run, artifacts, failures, diagnostics, { addon, release });
  // Release before addon: the addon hub only links release notes that exist.
  const releases = await upsertReleaseNote(vaultDir, run, artifacts, { failures, diagnostics, allRuns });
  const addonFile = await upsertAddonNote(vaultDir, run, allRuns);

  const indexes = await rebuildIndexes(vaultDir);
  const home = await updateHome(vaultDir, indexes.counts);

  const generated = [runFile, addonFile, home, ...indexes.files, ...releases.map((item) => item.file), ...diagnostics.map((item) => item.file), ...errors.map((error) => error.file)];
  const links = await checkVaultLinks(vaultDir, { files: generated });
  const missing = await missingErrorIds(vaultDir, errors.map((error) => error.id));
  const attemptedStages = stagesToDocument(run).length;

  return {
    vault: { dir: vaultDir, ready: await exists(path.join(vaultDir, "Home.md")), created },
    notes: { run: runFile, addon: addonFile, home },
    errors: errors.map((error) => ({ id: error.id, file: error.file, state: error.state, active: error.active })),
    diagnostics,
    releases,
    counts: indexes.counts,
    attemptedStages,
    links,
    index: { missingErrors: missing },
    known,
  };
}
