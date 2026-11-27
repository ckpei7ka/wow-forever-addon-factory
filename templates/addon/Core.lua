-- {{ADDON_TITLE}} for World of Warcraft: Forever (Interface 16001, client 1.60.1).
-- This file is loaded first by the TOC; keep it free of side effects other than wiring.

local ADDON_NAME, ns = ...

ns.name = ADDON_NAME
ns.version = "{{VERSION}}"
ns.prefix = "{{PREFIX}}"

local DEFAULTS = {
    enabled = true,
    debug = false,
}

local function copyDefaults(source, target)
    target = target or {}
    for key, value in pairs(source) do
        if type(value) == "table" then
            target[key] = copyDefaults(value, target[key])
        elseif target[key] == nil then
            target[key] = value
        end
    end
    return target
end

local function initialiseDatabase()
    _G["{{PREFIX}}_DB"] = copyDefaults(DEFAULTS, _G["{{PREFIX}}_DB"])
    ns.db = _G["{{PREFIX}}_DB"]
end

local frame = CreateFrame("Frame")
ns.frame = frame
frame:RegisterEvent("ADDON_LOADED")
frame:RegisterEvent("PLAYER_LOGIN")

frame:SetScript("OnEvent", function(_, event, arg1)
    if event == "ADDON_LOADED" and arg1 == ADDON_NAME then
        initialiseDatabase()
        -- Addon-specific setup that only needs saved variables goes here.
    elseif event == "PLAYER_LOGIN" then
        if ns.db and ns.db.enabled then
            -- Start gameplay features here. Never touch protected frames in combat.
        end
    end
end)

function ns.Print(message)
    print(("|cff33ff99%s|r: %s"):format(ADDON_NAME, tostring(message)))
end

function ns.Debug(message)
    if ns.db and ns.db.debug then
        ns.Print(message)
    end
end

local slash = "/" .. ADDON_NAME:lower()
SLASH_{{PREFIX}}1 = slash
SlashCmdList["{{PREFIX}}"] = function(message)
    local command = strtrim((message or ""):lower())
    if command == "debug" then
        ns.db.debug = not ns.db.debug
        ns.Print("debug " .. (ns.db.debug and "on" or "off"))
    elseif command == "reset" then
        _G["{{PREFIX}}_DB"] = copyDefaults(DEFAULTS, {})
        ns.db = _G["{{PREFIX}}_DB"]
        ns.Print("settings reset")
    else
        ns.Print(("v%s — /%s debug | reset"):format(ns.version, ADDON_NAME:lower()))
    end
end
