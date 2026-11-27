-- Greeting feature: the acceptance criteria for the Forever Hello demo.
-- Mainline API only, no protected actions, no arithmetic on potentially secret values.

local ADDON_NAME, ns = ...

local frame = CreateFrame("Frame")
frame:RegisterEvent("PLAYER_LOGIN")

frame:SetScript("OnEvent", function(_, event)
    if event ~= "PLAYER_LOGIN" then return end
    if not ns.db or not ns.db.enabled or not ns.db.greeting then return end
    local playerName = UnitName("player") or "hero"
    ns.Print(("Welcome to Forever, %s!"):format(playerName))
end)
