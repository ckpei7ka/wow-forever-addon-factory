# Forever platform checklist

- [ ] Client **1.60.1**, TOC `## Interface: 16001` (or `## Interface-Camelot: 16001`).
- [ ] Install path is `_forever_/Interface/AddOns/<Addon>`, not `_retail_` or `_classic_era_`.
- [ ] Lua **5.1** only: no `goto`, no `//`, no bitwise operators, no `table.unpack`.
- [ ] `WOW_PROJECT_ID == WOW_PROJECT_CAMELOT` (18) is the reliable Forever check.
- [ ] Combat values may be **secret**: no arithmetic/comparison without `issecretvalue()`.
- [ ] `GetRealmName()` / `GetRealmID()` can return blank; fall back to a literal key.
- [ ] SavedVariables are declared in the TOC and initialised on `ADDON_LOADED`.
- [ ] No `loadstring`, `RunScript`, `require`, `io`, `os.execute`.
- [ ] No protected-frame changes in combat; no taint.
- [ ] CurseForge file is tagged **Forever 1.60.1**, not Retail.
- [ ] Release tag matches the TOC `## Version`, e.g. tag `1.2.0` ↔ `## Version: 1.2.0`.
