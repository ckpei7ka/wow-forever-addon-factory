import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { unzipSync } from "fflate";
import { decide, normalizeRequirement } from "../core/analyze.mjs";
import { fallbackAudit } from "../core/audit.mjs";
import { lintLuaDir, lintLuaFile, validateXmlText } from "../core/lua.mjs";
import { ERROR_CATALOG, checkVaultLinks, searchKnowledge, writeDocumentation } from "../core/knowledge.mjs";
import { packageAddon } from "../core/package.mjs";
import { mergeCandidates, assessDuplicateRisk, buildResearchQueries } from "../core/research.mjs";
import { parseAddonDir, parseTocText } from "../core/toc.mjs";
import { bumpSemver, compareSemver, prependChangelog, resolveReleaseVersion, setVersionInTocs } from "../core/version.mjs";
import { loadEnv, tokenize } from "../core/util.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const DEMO = path.join(ROOT, "examples", "ForeverHello");

async function tempDir(prefix = "waf-test-") {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test("TOC parser reads Forever interface, files and metadata", () => {
  const toc = parseTocText(
    [
      "## Interface: 120100, 16001",
      "## Title: Example",
      "## Version: 1.2.3",
      "## SavedVariables: ExampleDB",
      "## X-Curse-Project-ID: 1234",
      "",
      "Core.lua",
      "Libs\\Lib.lua [AllowLoadGameType camelot]",
    ].join("\n"),
    "Example.toc",
  );
  assert.deepEqual(toc.meta.interfaceNumbers, [120100, 16001]);
  assert.equal(toc.meta.version, "1.2.3");
  assert.deepEqual(toc.meta.savedVariables, ["ExampleDB"]);
  assert.equal(toc.meta.curseProjectId, "1234");
  assert.deepEqual(toc.files.map((file) => file.path), ["Core.lua", "Libs/Lib.lua"]);
  assert.equal(toc.errors.length, 0);
});

test("TOC parser flags malformed directives, duplicates and missing files", async () => {
  const dir = await tempDir();
  const bad = parseTocText("## Interface 16001\n## Title: X\nCore.lua\n", "Bad.toc");
  assert.ok(bad.errors.some((error) => error.code === "TOC_BAD_DIRECTIVE"));

  await fs.writeFile(path.join(dir, "Core.lua"), "-- core\n");
  await fs.writeFile(
    path.join(dir, "Bad.toc"),
    "## Interface: 16001\n## Title: X\n## Version: 1.0.0\nCore.lua\nCore.lua\nMissing.lua\n",
  );
  const parsed = await parseAddonDir(dir, { profile: "forever" });
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errors.some((error) => error.code === "TOC_FILE_MISSING"));
  assert.ok(parsed.errors.some((error) => error.code === "TOC_DUPLICATE_FILE"));
});

test("TOC parser rejects a non-Forever Interface", async () => {
  const dir = await tempDir();
  await fs.writeFile(path.join(dir, "Retail.toc"), "## Interface: 120000\n## Title: X\n## Version: 1.0.0\n");
  const parsed = await parseAddonDir(dir, { profile: "forever" });
  assert.equal(parsed.profile, "mainline");
  assert.ok(parsed.errors.some((error) => error.code === "TOC_NOT_FOREVER"));
});

test("semver bumping handles stable and prerelease versions", () => {
  assert.equal(bumpSemver("1.2.3", "patch"), "1.2.4");
  assert.equal(bumpSemver("1.2.3", "minor"), "1.3.0");
  assert.equal(bumpSemver("1.2.3", "major"), "2.0.0");
  assert.equal(bumpSemver("1.2.3", "prerelease"), "1.2.4-beta.1");
  assert.equal(bumpSemver("1.2.3-beta.1", "prerelease"), "1.2.3-beta.2");
  assert.equal(bumpSemver("1.2.3-beta", "prerelease"), "1.2.3-beta.1");
  assert.equal(bumpSemver("1.2.3-beta.9", "prerelease"), "1.2.3-beta.10");
  assert.ok(compareSemver("1.2.3-beta.1", "1.2.3") < 0);
  assert.ok(compareSemver("1.2.4", "1.2.3") > 0);
});

test("developer scripts under tools/ are not linted as addon code", async () => {
  const dir = await tempDir("waf-lint-tools-");
  await fs.mkdir(path.join(dir, "tools"), { recursive: true });
  await fs.writeFile(dir ? path.join(dir, "tools", "smoke.lua") : "", "os.exit(0)\n", "utf8");
  const clean = await lintLuaDir(dir);
  assert.equal(clean.ok, true, clean.errors.map((e) => e.code).join(", "));
  await fs.writeFile(path.join(dir, "Core.lua"), "os.exit(0)\n", "utf8");
  const dirty = await lintLuaDir(dir);
  assert.equal(dirty.ok, false);
  assert.match(dirty.errors.map((e) => e.code).join(","), /LUA_OS_LIB/);
});

test("an explicit release version may repeat the TOC but never move backwards", () => {
  assert.equal(resolveReleaseVersion("1.2.0", { set: "1.2.0" }), "1.2.0");
  assert.equal(resolveReleaseVersion("1.2.0", { bump: "minor" }), "1.3.0");
  assert.equal(resolveReleaseVersion("1.2.0", { bump: "patch" }), "1.2.1");
  assert.throws(() => resolveReleaseVersion("1.2.0", { set: "1.1.9" }), /must be greater than/);
  assert.equal(resolveReleaseVersion("1.2.0", { set: "1.1.9", allowDowngrade: true }), "1.1.9");
});

test("version helpers update TOC and changelog", async () => {
  const dir = await tempDir();
  await fs.writeFile(path.join(dir, "Addon.toc"), "## Interface: 16001\n## Title: Addon\n## Version: 1.0.0\n");
  const updated = await setVersionInTocs(dir, "1.1.0");
  assert.deepEqual(updated.changed, ["Addon.toc"]);
  assert.match(await fs.readFile(path.join(dir, "Addon.toc"), "utf8"), /## Version: 1\.1\.0/);

  const first = await prependChangelog(dir, "1.1.0", "- Added a thing");
  assert.equal(first.changed, true);
  const text = await fs.readFile(path.join(dir, "CHANGELOG.md"), "utf8");
  assert.match(text, /## \[1\.1\.0\]/);
  assert.match(text, /Added a thing/);
  const second = await prependChangelog(dir, "1.1.0", "- Duplicate");
  assert.equal(second.changed, false);
});

test("version helpers treat an already current TOC as up to date", async () => {
  const dir = await tempDir();
  await fs.writeFile(path.join(dir, "Addon.toc"), "## Interface: 16001\n## Title: Addon\n## Version: 1.1.0\n");
  const current = await setVersionInTocs(dir, "1.1.0");
  assert.deepEqual(current.changed, []);
  assert.equal(current.alreadyCurrent, true);

  const bare = await tempDir();
  await fs.writeFile(path.join(bare, "Addon.toc"), "## Interface: 16001\n## Title: Addon\n");
  await assert.rejects(() => setVersionInTocs(bare, "1.2.0"), /No TOC with a ## Version directive/);
});

test("Lua linter catches 5.1 hazards but ignores color codes", async () => {
  const dir = await tempDir();
  const good = path.join(dir, "Good.lua");
  await fs.writeFile(good, 'local msg = "|cff33ff99Hello|r"\nprint(msg)\n');
  const goodResult = await lintLuaFile(good);
  assert.equal(goodResult.ok, true);
  assert.deepEqual(goodResult.errors, []);

  const bad = path.join(dir, "Bad.lua");
  await fs.writeFile(bad, 'local f = loadstring("return 1")\nlocal x = 5 // 2\n');
  const badResult = await lintLuaFile(bad);
  assert.equal(badResult.ok, false);
  assert.ok(badResult.errors.some((error) => /loadstring/.test(error.message)));
});

test("XML validation accepts a frame and rejects unbalanced tags", () => {
  const ok = validateXmlText("<Ui><Frame name=\"X\"><Anchor point=\"CENTER\"/></Frame></Ui>");
  assert.equal(ok.ok, true);
  const bad = validateXmlText("<Ui><Frame></Ui>");
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length > 0);
});

test("packaging produces a single-top-level Forever zip", async () => {
  if (!(await fs.stat(DEMO).catch(() => null))) return;
  const out = await tempDir();
  const result = await packageAddon(DEMO, { outDir: out, version: "9.9.9" });
  assert.equal(result.ok, true);
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
  const entries = Object.keys(unzipSync(await fs.readFile(result.zipPath)));
  assert.ok(entries.every((entry) => entry.startsWith("ForeverHello/")));
  assert.ok(entries.includes("ForeverHello/ForeverHello.toc"));
  assert.ok(entries.filter((entry) => entry.endsWith("/")).length === 0);
});

test("packaging is byte-reproducible across builds", async () => {
  if (!(await fs.stat(DEMO).catch(() => null))) return;
  const firstOut = await tempDir();
  const secondOut = await tempDir();
  const first = await packageAddon(DEMO, { outDir: firstOut, version: "1.0.0" });
  const second = await packageAddon(DEMO, { outDir: secondOut, version: "1.0.0" });
  assert.equal(first.sha256, second.sha256, "same inputs must produce the same SHA256");
  assert.deepEqual(await fs.readFile(first.zipPath), await fs.readFile(second.zipPath));
});

test("analysis adopts a full Forever match and builds when nothing matches", () => {
  const requirement = normalizeRequirement({
    description: "Track daily quests",
    mustHave: ["daily quest tracker", "saved variables"],
  });
  const match = {
    name: "DailyTracker",
    url: "https://example.com/dailytracker",
    supportsForever: true,
    foreverEvidence: "Interface 16001",
    downloads: 250000,
    daysSinceUpdate: 10,
    summary: "Daily quest tracker with saved variables and a compact UI",
    license: "MIT",
  };
  const adopt = decide([match], requirement);
  assert.equal(adopt.decision, "adopt");
  assert.equal(adopt.primary.name, "DailyTracker");

  const build = decide([], requirement);
  assert.equal(build.decision, "build");
  assert.equal(build.primary, null);
});

test("research merge deduplicates by URL and sums sources", () => {
  const merged = mergeCandidates([
    [{ name: "A", url: "https://example.com/a", score: 10, source: "github" }],
    [
      { name: "A", url: "https://example.com/a", score: 5, source: "curseforge" },
      { name: "B", url: "https://example.com/b", score: 3, source: "curseforge" },
    ],
  ]);
  assert.equal(merged.length, 2);
  const a = merged.find((item) => item.name === "A");
  assert.deepEqual(a.sources.sort(), ["curseforge", "github"]);
  assert.equal(a.score, 10);
});

test("knowledge vault keeps one note per error, dedupes runs and preserves manual notes", async () => {
  const vaultDir = await tempDir("waf-vault-");
  const failedGate = {
    id: "audit_errors",
    ok: false,
    detail: "Core.lua: SavedVariables written without ADDON_LOADED",
    at: "2026-01-01T11:00:00.000Z",
  };
  const run = {
    id: "20260101-demo",
    name: "Demo",
    status: "done",
    createdAt: "2026-01-01T10:00:00.000Z",
    updatedAt: "2026-01-01T12:00:00.000Z",
    addon: { name: "Demo Display", dir: "addons/Demo", version: "0.1.0", repo: "acme/demo" },
    featureSpec: { description: "Track daily quests", mustHave: ["show a timer"], niceToHave: [] },
    stages: {
      research: { status: "passed", attempts: 1, gates: [], notes: "" },
      test: { status: "failed", attempts: 1, gates: [failedGate], notes: "" },
    },
    events: [
      {
        type: "stage.failed",
        detail: "test audit_errors",
        at: failedGate.at,
        data: { gates: [failedGate] },
      },
    ],
  };

  // A run that is not documented in this vault must not be linked from the addon note.
  const undocumented = { ...run, id: "20251231-demo" };
  const first = await writeDocumentation(run, null, { vaultDir, runs: [run, undocumented] });
  assert.equal(first.errors.length, 1);
  assert.equal(first.errors[0].id, "ERR-test-audit-errors");
  assert.equal(first.errors[0].state, "open");
  assert.deepEqual(first.index.missingErrors, []);
  assert.equal(first.links.ok, true);
  assert.equal(first.diagnostics.length, 2);

  const errorFile = path.join(vaultDir, "30-Errors", "ERR-test-audit-errors.md");
  const errorText = await fs.readFile(errorFile, "utf8");
  assert.match(errorText, /## Причина/);
  assert.match(errorText, /## Профилактика/);
  assert.match(errorText, /SavedVariables written without ADDON_LOADED/);
  assert.match(errorText, /\[\[20260101-demo\]\]/);

  const runFile = path.join(vaultDir, "10-Runs", "20260101-demo.md");
  assert.match(await fs.readFile(runFile, "utf8"), /\[\[ERR-test-audit-errors\]\]/);
  assert.match(await fs.readFile(path.join(vaultDir, "20-Addons", "Demo.md"), "utf8"), /\[\[20260101-demo\]\]/);
  assert.doesNotMatch(
    await fs.readFile(path.join(vaultDir, "20-Addons", "Demo.md"), "utf8"),
    /20251231-demo/,
    "addon note does not link runs missing from this vault",
  );
  assert.match(await fs.readFile(path.join(vaultDir, "Home.md"), "utf8"), /waf:start/);

  const hits = await searchKnowledge("SavedVariables audit_errors", { vaultDir });
  assert.ok(hits.some((hit) => hit.id === "ERR-test-audit-errors"), "error note is searchable");

  await fs.appendFile(runFile, "\n## Ручная заметка\n\nНе потерять это.\n");
  const resolved = {
    ...run,
    updatedAt: "2026-01-02T09:00:00.000Z",
    stages: {
      research: run.stages.research,
      test: { status: "passed", attempts: 2, gates: [{ ...failedGate, ok: true }], notes: "" },
    },
  };
  await writeDocumentation(resolved, null, { vaultDir, runs: [run] });
  const resolvedError = await fs.readFile(errorFile, "utf8");
  assert.match(resolvedError, /state: observed/);
  assert.equal((resolvedError.match(/\[\[20260101-demo\]\]/g) ?? []).length, 1, "occurrence is updated, not duplicated");
  assert.match(await fs.readFile(runFile, "utf8"), /Не потерять это/);

  const secondRun = {
    ...run,
    id: "20260102-demo",
    updatedAt: "2026-01-03T10:00:00.000Z",
    stages: {
      research: run.stages.research,
      test: { status: "failed", attempts: 1, gates: [failedGate], notes: "" },
    },
    events: [],
  };
  const third = await writeDocumentation(secondRun, null, { vaultDir, runs: [run, secondRun] });
  const deduped = await fs.readFile(errorFile, "utf8");
  assert.match(deduped, /runs_seen: 2/);
  assert.equal((deduped.match(/^- \[\[/gm) ?? []).length, 2, "one occurrence per run");
  assert.equal(third.errors[0].state, "open");

  const addonAfter = await fs.readFile(path.join(vaultDir, "20-Addons", "Demo.md"), "utf8");
  assert.match(addonAfter, /\[\[20260102-demo\]\]/, "documented run is linked after it gets a note");

  const links = await checkVaultLinks(vaultDir);
  assert.equal(links.ok, true, links.broken.join("; "));
});

test("release note links run, addon, errors and diagnostics", async () => {
  const vaultDir = await tempDir("waf-vault-release-");
  const runDir = await tempDir("waf-run-release-");
  const failedGate = {
    id: "audit_errors",
    ok: false,
    detail: "Core.lua: SavedVariables written without ADDON_LOADED",
    at: "2026-02-01T11:00:00.000Z",
  };
  const run = {
    id: "20260201-demo",
    name: "Demo",
    status: "done",
    createdAt: "2026-02-01T10:00:00.000Z",
    updatedAt: "2026-02-01T12:00:00.000Z",
    addon: { name: "Demo Display", dir: "addons/Demo", version: "0.1.0", repo: "acme/demo" },
    featureSpec: { description: "Track daily quests", mustHave: ["show a timer"], niceToHave: [] },
    stages: {
      intake: { status: "passed", attempts: 0, gates: [{ id: "name", ok: true, detail: "Demo" }], notes: "" },
      research: { status: "passed", attempts: 1, gates: [], notes: "" },
      test: { status: "failed", attempts: 1, gates: [failedGate], notes: "" },
      version: { status: "passed", attempts: 1, gates: [], notes: "" },
      deploy: { status: "passed", attempts: 1, gates: [], notes: "" },
      verify: { status: "passed", attempts: 1, gates: [], notes: "" },
    },
    events: [
      {
        type: "stage.failed",
        detail: "test audit_errors",
        at: failedGate.at,
        data: { gates: [failedGate] },
      },
    ],
  };
  const writeReleaseArtifacts = async (dir, version) => {
    await fs.writeFile(
      path.join(dir, "deploy.json"),
      JSON.stringify({
        live: true,
        github: { repoUrl: "https://github.com/acme/demo" },
        curseforge: { projectUrl: "https://www.curseforge.com/wow/addons/demo" },
        zip: { zipName: `Demo-${version}.zip` },
      }),
    );
    await fs.writeFile(path.join(dir, "verify.json"), JSON.stringify({ zip: { entries: 4, interface: [16001] } }));
  };
  await writeReleaseArtifacts(runDir, "0.1.0");

  const first = await writeDocumentation(run, runDir, { vaultDir, runs: [run] });
  assert.equal(first.links.ok, true, first.links.broken.join("; "));
  assert.equal(first.releases.length, 1);

  const releaseFile = path.join(vaultDir, "60-Releases", "Demo-0-1-0.md");
  const release = await fs.readFile(releaseFile, "utf8");
  assert.match(release, /\[\[20260201-demo\]\]/, "release links its run");
  assert.match(release, /\[\[Demo\]\]/, "release links its addon");
  assert.match(release, /\[\[ERR-test-audit-errors\]\]/, "release links the run errors");
  assert.match(release, /\[\[20260201-demo-test\]\]/, "release links the diagnostics");
  assert.match(release, /github\.com\/acme\/demo/);

  const diagnostic = await fs.readFile(path.join(vaultDir, "40-Diagnostics", "20260201-demo-test.md"), "utf8");
  assert.match(diagnostic, /\[\[Demo-0-1-0/, "diagnostic links the release");
  assert.match(diagnostic, /\[\[ERR-test-audit-errors\]\]/, "diagnostic links the failed gate");
  assert.match(diagnostic, /\[\[20260201-demo\]\]/, "diagnostic links its run");

  assert.match(await fs.readFile(path.join(vaultDir, "30-Errors", "ERR-test-audit-errors.md"), "utf8"), /\[\[Demo-0-1-0/, "error links the release");
  assert.match(await fs.readFile(path.join(vaultDir, "10-Runs", "20260201-demo.md"), "utf8"), /\[\[Demo-0-1-0/, "run links the release");
  const addonNote = await fs.readFile(path.join(vaultDir, "20-Addons", "Demo.md"), "utf8");
  assert.match(addonNote, /\[\[Demo-0-1-0/, "addon hub links the release");
  assert.match(addonNote, /\[\[20260201-demo-intake/, "addon hub keeps diagnostics of stages that passed");

  // Error notes from older vault versions gain the graph section without losing manual text.
  const errorFile = path.join(vaultDir, "30-Errors", "ERR-test-audit-errors.md");
  const legacy = (await fs.readFile(errorFile, "utf8")).replace(
    /## Связи\n\n[\s\S]*?\n\n## Встречался в/,
    "## Встречался в",
  );
  await fs.writeFile(errorFile, `${legacy.trimEnd()}\n\n## Заметки\n\n- ручная заметка\n`);
  await writeDocumentation(run, runDir, { vaultDir, runs: [run] });
  const upgraded = await fs.readFile(errorFile, "utf8");
  assert.match(upgraded, /## Связи\n\n- Аддон: \[\[Demo\]\]/, "legacy error note regains the links block");
  assert.match(upgraded, /\[\[Demo-0-1-0\|Demo v0\.1\.0\]\]/, "links block points at the release");
  assert.match(upgraded, /ручная заметка/, "manual text survives regeneration");

  const runDir2 = await tempDir("waf-run-release-");
  await writeReleaseArtifacts(runDir2, "0.2.0");
  const run2 = {
    ...run,
    id: "20260202-demo",
    createdAt: "2026-02-02T10:00:00.000Z",
    updatedAt: "2026-02-02T12:00:00.000Z",
    addon: { ...run.addon, version: "0.2.0" },
  };
  const second = await writeDocumentation(run2, runDir2, { vaultDir, runs: [run, run2] });
  assert.equal(second.links.ok, true, second.links.broken.join("; "));
  const release2 = await fs.readFile(path.join(vaultDir, "60-Releases", "Demo-0-2-0.md"), "utf8");
  assert.match(release2, /\[\[Demo-0-1-0\]\]/, "newer release links the previous one");

  // Re-documenting the older run fills its forward link to the newer release.
  await writeDocumentation(run, runDir, { vaultDir, runs: [run, run2] });
  const release1 = await fs.readFile(releaseFile, "utf8");
  assert.match(release1, /Следующий релиз: \[\[Demo-0-2-0\]\]/, "older release links the next one");

  const links = await checkVaultLinks(vaultDir);
  assert.equal(links.ok, true, links.broken.join("; "));
});

test("error catalog explains every gate in the pipeline", async () => {
  const source = await fs.readFile(path.join(ROOT, "pipeline", "stages.mjs"), "utf8");
  const gates = new Set();
  for (const match of source.matchAll(/gate\(\s*"([a-z]+)"\s*,\s*"([a-z_]+)"/g)) gates.add(`${match[1]}/${match[2]}`);
  assert.ok(gates.size >= 30, `found ${gates.size} gates`);
  const missing = [...gates].filter((key) => !ERROR_CATALOG[key]);
  assert.deepEqual(missing, [], `gates without an ERROR_CATALOG explanation: ${missing.join(", ")}`);
});

test("fallback audit only warns about an unguarded realm lookup", async () => {
  const guarded = await tempDir();
  await fs.writeFile(
    path.join(guarded, "Core.lua"),
    'local realm = GetRealmName()\nif not realm or realm == "" then realm = "Forever" end\n',
  );
  await fs.writeFile(
    path.join(guarded, "Demo.toc"),
    "## Interface: 16001\n## Title: Demo\n## Version: 1.0.0\nCore.lua\n",
  );
  const guardedResult = await fallbackAudit(guarded);
  assert.ok(
    !guardedResult.warnings.some((warning) => warning.id === "REALM_ID_BLANK"),
    "a code path with a literal realm fallback is not flagged",
  );

  const bare = await tempDir();
  await fs.writeFile(path.join(bare, "Core.lua"), "local realm = GetRealmName()\n");
  await fs.writeFile(
    path.join(bare, "Demo.toc"),
    "## Interface: 16001\n## Title: Demo\n## Version: 1.0.0\nCore.lua\n",
  );
  const bareResult = await fallbackAudit(bare);
  assert.ok(
    bareResult.warnings.some((warning) => warning.id === "REALM_ID_BLANK"),
    "an unguarded realm lookup is flagged",
  );
});

test("tokenize splits camelCase addon names into searchable words", () => {
  assert.deepEqual(tokenize("WritCrateProfit"), ["writ", "crate", "profit"]);
  const foreverTokens = tokenize("ForeverWritsAndCrates");
  assert.ok(foreverTokens.includes("writ") && foreverTokens.includes("crate"));
  assert.ok(!foreverTokens.includes("and"), "filler words are dropped");
});

test("research builds short queries from the name and must-have terms", () => {
  const built = buildResearchQueries({
    name: "WritCrateProfit",
    description: "Tracks writ and crate fill prices",
    mustHave: ["show Craftsman's Writ price", "bundle Waylaid Crates"],
    niceToHave: [],
  });
  assert.deepEqual(built.nameTerms, ["writ", "crate", "profit"]);
  assert.ok(built.queries.length >= 3, "several short queries are generated");
  assert.ok(
    built.queries.every((query) => query.split(" ").length <= 4),
    "no query is a long prose sentence",
  );
  assert.ok(
    built.queries.some((query) => query.includes("writ") && query.includes("crate")),
    "the name words are searched together",
  );
  assert.ok(built.terms.includes("craftsman") || built.terms.includes("price"), "must-have terms contribute");
});

test("duplicate risk flags an existing similar Forever addon and ignores unrelated ones", () => {
  const requirement = {
    name: "Writ & Crate Profit",
    description: "Tracks Craftsman Writ and Waylaid Crate fill prices",
    mustHave: ["show Craftsman's Writ price", "bundle Waylaid Crates"],
    niceToHave: [],
  };
  const similar = assessDuplicateRisk(
    [
      {
        name: "ForeverWritsAndCrates",
        url: "https://github.com/KBSWoWForeverAddons/ForeverWritsAndCrates",
        description: "writ crate bundle",
        supportsForever: true,
        keywords: [],
      },
    ],
    requirement,
  );
  assert.equal(similar.risk, "high");
  assert.equal(similar.stopRecommended, true);
  assert.equal(similar.closest[0].url, "https://github.com/KBSWoWForeverAddons/ForeverWritsAndCrates");

  const exact = assessDuplicateRisk(
    [{ name: "Writ & Crate Profit", supportsForever: true, description: "writ crate", keywords: [] }],
    requirement,
  );
  assert.equal(exact.risk, "high");

  const unrelated = assessDuplicateRisk(
    [{ name: "AtlasLoot", supportsForever: true, description: "loot browser", keywords: [] }],
    requirement,
  );
  assert.equal(unrelated.risk, "low");
  assert.equal(unrelated.stopRecommended, false);
});

test("force-build without a reason is not a valid override", () => {
  const requirement = { name: "Writ & Crate Profit", mustHave: ["show Craftsman Writ price"] };
  const candidates = [
    { name: "ForeverWritsAndCrates", url: "x", supportsForever: true, description: "writ crate", downloads: 100, keywords: [] },
  ];
  const rejected = decide(candidates, requirement, { forceBuild: true });
  assert.equal(rejected.override.valid, false);
  assert.match(rejected.rationale.join(" "), /without a reason/i);

  const accepted = decide(candidates, requirement, { forceBuild: true, forceReason: "different pricing model" });
  assert.equal(accepted.override.valid, true);
  assert.equal(accepted.decision, "build");
  assert.match(accepted.nextAction, /different pricing model/);
});

test("loadEnv fills missing keys but never overrides the real environment", async () => {
  const dir = await tempDir();
  const file = path.join(dir, ".env");
  await fs.writeFile(file, 'WAF_TEST_FROM_FILE="from-file"\nWAF_TEST_EXISTING=from-file\n# comment\n');
  process.env.WAF_TEST_EXISTING = "from-process";
  delete process.env.WAF_TEST_FROM_FILE;
  try {
    const loaded = loadEnv(file);
    assert.equal(process.env.WAF_TEST_FROM_FILE, "from-file");
    assert.equal(process.env.WAF_TEST_EXISTING, "from-process");
    assert.ok(loaded.includes("WAF_TEST_FROM_FILE"));
    assert.ok(!loaded.includes("WAF_TEST_EXISTING"), "existing variables are left alone");
  } finally {
    delete process.env.WAF_TEST_FROM_FILE;
    delete process.env.WAF_TEST_EXISTING;
  }
});
