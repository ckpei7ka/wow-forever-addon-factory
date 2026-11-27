/**
 * Single source of truth for World of Warcraft: Forever platform facts.
 * Every value below is verified against author-facing sources (Nov 2026).
 * Keep docs/forever-platform.md in sync.
 */
export const FOREVER = Object.freeze({
  game: "World of Warcraft: Forever",
  shortName: "Forever",
  clientVersion: "1.60.1",
  interface: 16001,
  projectId: 18,
  projectConstant: "WOW_PROJECT_CAMELOT",
  gameType: "camelot",
  gameFamily: "mainline",
  luaVersion: "5.1",
  installFolder: "_forever_",
  addonRelativePath: "Interface/AddOns",
  curseforgeGameVersion: "1.60.1",
  wagoGameVersion: "1.60.1",
  tocInterfaceLine: "## Interface: 16001",
  tocAlternatives: ["## Interface: 16001", "## Interface-Camelot: 16001", "_Camelot.toc suffix"],
  docs: {
    apiNotes:
      "https://github.com/Tentts/wow-silkroad/blob/master/docs/FOREVER_API_NOTES.md",
    addonApi: "https://wowforeveraddons.com/articles/wow-forever-addon-api",
    development: "https://github.com/Tautellini/TautelliniAddons/blob/main/docs/forever-addon-development.md",
    tocFormat: "https://warcraft.wiki.gg/wiki/TOC_format",
    secretValues: "https://warcraft.wiki.gg/wiki/Secret_Values",
    curseforgeMigration: "https://blog.curseforge.com/wow-forever-migrate-addons-beta-to-live",
    packager: "https://github.com/BigWigsMods/packager",
  },
  addonDir(installRoot) {
    return `${installRoot.replace(/[\\/]+$/, "")}/${FOREVER.installFolder}/${FOREVER.addonRelativePath}`;
  },
});

export const FOREVER_RULES = Object.freeze([
  "Write against the Mainline (retail) API, never the Classic Era 1.12 API.",
  "Lua is 5.1: no goto, no integer division //, no bitwise operators, use bit library if needed.",
  "Set Interface 16001 (or Interface-Camelot: 16001). Forever is game type camelot, project id 18.",
  "Detect Forever with WOW_PROJECT_ID == WOW_PROJECT_CAMELOT, but keep the addon loadable on Retail.",
  "Combat data may be secret: never do arithmetic, comparisons or concatenation on values that can be secret; use issecretvalue() guards and pass values straight to display APIs.",
  "GetRealmID / GetRealmName / C_BattleNet realm data can return blank on Forever; never key saved data by realm without a fallback.",
  "No protected actions in combat, no tainting secure frames, no loadstring on downloaded data.",
  "Declare SavedVariables in the TOC, initialise them on ADDON_LOADED, never store frames or functions.",
  "Do not hard-code a Retail-only Interface number; CI must prove the 16001 TOC loads.",
  "Test with addon-auditor profile 'forever'; a Retail-only smoke test is not enough.",
]);

export function foreverSupportFromText(text = "") {
  const haystack = String(text).toLowerCase();
  return (
    haystack.includes("wow forever") ||
    haystack.includes("world of warcraft: forever") ||
    haystack.includes("camelot") ||
    haystack.includes("16001") ||
    haystack.includes("1.60.1") ||
    haystack.includes("_forever_")
  );
}
