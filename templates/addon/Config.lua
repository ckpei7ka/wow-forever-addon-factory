-- Configuration surface. Keep it small at first: a slash command plus a
-- Settings panel registered only when the modern Settings API exists.

local _, ns = ...

local function buildPanel()
    if type(Settings) ~= "table" or type(Settings.RegisterCanvasLayoutCategory) ~= "function" then
        return nil
    end

    local panel = CreateFrame("Frame", "{{ADDON_NAME}}OptionsPanel")
    panel.name = "{{ADDON_TITLE}}"

    local title = panel:CreateFontString(nil, "ARTWORK", "GameFontNormalLarge")
    title:SetPoint("TOPLEFT", 16, -16)
    title:SetText("{{ADDON_TITLE}}")

    local version = panel:CreateFontString(nil, "ARTWORK", "GameFontHighlightSmall")
    version:SetPoint("TOPLEFT", title, "BOTTOMLEFT", 0, -4)
    version:SetText("Version " .. ns.version .. " · Forever 1.60.1")

    local checkbox = CreateFrame("CheckButton", nil, panel, "InterfaceOptionsCheckButtonTemplate")
    checkbox:SetPoint("TOPLEFT", version, "BOTTOMLEFT", 0, -16)
    checkbox.Text:SetText("Enable {{ADDON_TITLE}}")
    checkbox:SetChecked(ns.db.enabled)
    checkbox:SetScript("OnClick", function(self)
        ns.db.enabled = self:GetChecked() and true or false
        ns.Print("addon " .. (ns.db.enabled and "enabled" or "disabled"))
    end)

    local category = Settings.RegisterCanvasLayoutCategory(panel, panel.name)
    Settings.RegisterAddOnCategory(category)
    ns.settingsCategory = category
    return category
end

local frame = CreateFrame("Frame")
frame:RegisterEvent("PLAYER_LOGIN")
frame:SetScript("OnEvent", function()
    buildPanel()
end)
