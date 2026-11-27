# Платформа WoW Forever

Справка по клиенту, TOC и API, на которую опирается фабрика. Все константы продублированы в `core/forever.mjs` — если платформа обновится, править нужно там.

## Версии и идентификаторы

| Параметр | Значение (ноябрь 2026) |
|---|---|
| Игра | World of Warcraft: Forever |
| Клиент | 1.60.1 |
| TOC Interface | **16001** |
| Внутренний тип игры | `camelot` |
| `WOW_PROJECT_ID` | **18** (`WOW_PROJECT_CAMELOT`) |
| Семейство API | mainline (код Midnight 12.x), **не** Classic 1.12 |
| Lua | 5.1 |
| Каталог установки | `World of Warcraft\_forever_\Interface\AddOns` |
| CurseForge flavor | Forever, `gameVersionTypeId = 88568`, версия `1.60.1` |
| Wago | канал `forever`, `1.60.1` |

Бета использовала `_classic_beta_`; живой клиент — `_forever_`. При миграции переносят `Interface` и `WTF` в `_forever_`.

## TOC

Минимальный корректный TOC:

```toc
## Interface: 16001
## Title: My Addon
## Notes: What it does
## Author: You
## Version: 1.0.0
## SavedVariables: MYADDON_DB

Core.lua
```

Варианты, встречающиеся в Forever-аддонах:

```toc
## Interface: 16001
## Interface-Camelot: 16001
```

или отдельный файл `MyAddon_Camelot.toc`. Для мультиклиентских аддонов:

```toc
## Interface: 120100, 16001
```

`16001` можно указывать в `-Mainline.toc`, но **нельзя** в `-Classic.toc` (packager 2.7.0+). Если TOC перечисляет несколько версий, а релиз нужен только Forever, используйте `-g 1.60.1` в packager.

Полезные директивы:

```toc
## X-Curse-Project-ID: 123456
## X-Wago-ID: abcdefgh
## X-WoWI-ID: 12345
## SavedVariables: MYADDON_DB
## SavedVariablesPerCharacter: MYADDON_CHAR_DB
## Dependencies: SomeLib
## OptionalDeps: OtherAddon
## LoadOnDemand: 1
```

Inline-условия загрузки:

```toc
Libs\LibStub\LibStub.lua [AllowLoadGameType camelot]
```

## API: что важно для Forever

### 1. Mainline API, не 1.12

Код должен использовать актуальные API: `C_*` namespace, `CreateFrame`, `Settings`/`InterfaceOptions`, `C_Timer`, `hooksecurefunc`. Старые Classic-паттерны (`this`, `getglobal`, `ChatFrame1:AddMessage` без проверок) могут не работать.

### 2. Secret values в бою

В боевых условиях часть данных приходит как «secret values»: их можно передавать, конкатенировать, хранить, но **арифметика и сравнение** вызывают Lua-ошибку. Это касается здоровья, урона, ресурсов и т.п.

```lua
local function SafeNumber(value)
    if type(value) ~= "number" then return nil end
    if issecretvalue and issecretvalue(value) then return nil end
    return value
end

local function SafePercent(current, maximum)
    local c, m = SafeNumber(current), SafeNumber(maximum)
    if not c or not m or m == 0 then return nil end
    return math.floor((c / m) * 100 + 0.5)
end
```

Правила:

- не делать `value + 0`, `value > 0`, `math.*` над потенциально секретным значением;
- проверять `issecretvalue` до арифметики/сравнения;
- не кэшировать секретные значения и не отправлять их в чат/аддон-каналы;
- UI, которое показывает числа, должно уметь работать с `nil` («—»).

### 3. Realm ID может быть пустым

`GetRealmID()`, `GetRealmName()`, данные `C_BattleNet` на Forever могут возвращать пустую строку/`nil`. Не строить на realm ID уникальные ключи без fallback:

```lua
local function RealmKey()
    local name = GetRealmName and GetRealmName() or ""
    if name == "" then name = "Forever" end
    return name
end
```

### 4. Защищённые действия

Не вызывать `CastSpellByName`, `UseItemByName`, `RunMacro` и подобное из аддона вне защищённого контекста. Для кнопок использовать `SecureActionButtonTemplate` и `/click`.

### 5. SavedVariables

- объявлять в TOC (`## SavedVariables`), инициализировать в `ADDON_LOADED`;
- не писать в SavedVariables каждый кадр — батчить и сохранять по событиям;
- миграции версий делать явно (`db.version`).

### 6. Загрузка и события

```lua
local frame = CreateFrame("Frame")
frame:RegisterEvent("ADDON_LOADED")
frame:RegisterEvent("PLAYER_LOGIN")
frame:SetScript("OnEvent", function(_, event, arg1)
    if event == "ADDON_LOADED" and arg1 == ADDON_NAME then
        MyAddonDB = MyAddonDB or {}
    elseif event == "PLAYER_LOGIN" then
        -- safely use saved variables
    end
end)
```

## Установка и проверка

1. Закрыть клиент.
2. Скопировать папку аддона в `World of Warcraft\_forever_\Interface\AddOns\<Addon>`.
3. Запустить игру, включить аддон в списке (меню «Аддоны»).
4. Проверить `/reload`, `/console scriptErrors 1`.

Для CI zip: один верхний каталог, внутри TOC и Lua/XML. `waf test` и `waf verify` проверяют это автоматически.

## Чек-лист совместимости

- [ ] `## Interface: 16001` (или `Interface-Camelot`) в главном TOC.
- [ ] Нет Lua 5.2+ синтаксиса: `goto`, `//`, битовые операторы.
- [ ] Нет `loadstring`, `RunScript`, `require`, `io.*`, опасного `os.*`.
- [ ] Все файлы из TOC существуют; нет дублей.
- [ ] `## Version` — semver.
- [ ] `SavedVariables` объявлены и инициализируются в `ADDON_LOADED`.
- [ ] Арифметика/сравнения защищены `issecretvalue`.
- [ ] Нет жёсткой зависимости от `GetRealmID`.
- [ ] Нет защищённых действий вне secure-шаблонов.
- [ ] Проверено в бою, не только в городе.
- [ ] Нет конфликтов с популярными аддонами (Questie, DBM, Bartender4, Plater, ThreatPlates, TSM, Gargul).

## Источники

- `wowforeveraddons.com/articles/wow-forever-addon-api`
- `github.com/Tentts/wow-silkroad/blob/master/docs/FOREVER_API_NOTES.md`
- `github.com/Tautellini/TautelliniAddons/blob/main/docs/forever-addon-development.md`
- `warcraft.wiki.gg/wiki/TOC_format`
- `blog.curseforge.com/wow-forever-migrate-addons-beta-to-live`
- `wowforeveraddons.com/best`
- `azeroth.wiki/forever/addons`
- `github.com/BigWigsMods/packager` (PR #202, releases 2.6.0/2.7.0)
