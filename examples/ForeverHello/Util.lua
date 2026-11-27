-- Forever-safe helpers. Combat values can be "secret" on WoW Forever: they can be
-- passed around and displayed, but arithmetic/comparison raises a Lua error.
-- Always gate math behind issecretvalue().

local _, ns = ...

function ns.IsSecret(value)
    return type(issecretvalue) == "function" and issecretvalue(value) and true or false
end

function ns.SafeNumber(value, fallback)
    if ns.IsSecret(value) then return fallback end
    local number = tonumber(value)
    if number == nil then return fallback end
    return number
end

function ns.SafePercent(current, maximum)
    if ns.IsSecret(current) or ns.IsSecret(maximum) then return nil end
    local c = tonumber(current)
    local m = tonumber(maximum)
    if not c or not m or m <= 0 then return nil end
    return (c / m) * 100
end

-- Realm APIs can return an empty string on Forever. Never key saved data by an
-- unguarded realm name: fall back to a stable literal.
function ns.RealmKey()
    local realm = type(GetRealmName) == "function" and GetRealmName() or nil
    if not realm or realm == "" then realm = "Forever" end
    return realm
end

function ns.CharacterKey()
    local name = type(UnitName) == "function" and UnitName("player") or nil
    if not name or name == "" then name = "Unknown" end
    return name .. "-" .. ns.RealmKey()
end

function ns.Round(value, decimals)
    local number = ns.SafeNumber(value, 0)
    local factor = 10 ^ (decimals or 0)
    return math.floor(number * factor + 0.5) / factor
end

function ns.FormatNumber(value)
    local number = ns.SafeNumber(value, nil)
    if number == nil then return "—" end
    if number >= 1e6 then return ("%.2fM"):format(number / 1e6) end
    if number >= 1e3 then return ("%.1fK"):format(number / 1e3) end
    return tostring(math.floor(number))
end
