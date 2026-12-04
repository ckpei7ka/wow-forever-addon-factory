#!/usr/bin/env node
import { promises as fs } from "node:fs";
import path from "node:path";
import process from "node:process";
import { auditAddon, findAuditor } from "../core/audit.mjs";
import { formatScore, listEvalSuites, scoreSuite } from "../core/evals.mjs";
import { searchKnowledge } from "../core/knowledge.mjs";
import { researchExistingAddons } from "../core/research.mjs";
import { FOREVER, FOREVER_RULES } from "../core/forever.mjs";
import { emptyStages, finishStage, listRuns, loadRun, newRun, nextStage, saveRun, STAGES, summary } from "../core/run.mjs";
import { exists, loadEnv, ROOT, run, TEMPLATES_DIR } from "../core/util.mjs";
import { checkSkills, installSkills, listSkills, validateSkills } from "../core/skills.mjs";
import { parseArgs } from "./args.mjs";
import { checkDocs, syncDocs } from "./docs.mjs";
import { runStage } from "./stages.mjs";

const STAGE_ALIASES = new Set(STAGES.filter((stage) => stage !== "intake"));

function out(...args) {
  process.stdout.write(`${args.join(" ")}\n`);
}

function json(data) {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function addonNameFromSlug(slug) {
  return String(slug)
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function printPlatform() {
  out(`${FOREVER.game}`);
  out(`client ${FOREVER.clientVersion} | TOC ${FOREVER.interface} | project ${FOREVER.projectConstant} (${FOREVER.projectId})`);
  out(`game type ${FOREVER.gameType} | API family ${FOREVER.gameFamily} | Lua ${FOREVER.luaVersion}`);
  out(`install: <WoW>/${FOREVER.installFolder}/${FOREVER.addonRelativePath}/<Addon>`);
  out(`CurseForge game version ${FOREVER.curseforgeGameVersion} (type id 88568) | Wago ${FOREVER.wagoGameVersion}`);
  out("");
  out("Rules:");
  for (const rule of FOREVER_RULES) out(`  - ${typeof rule === "string" ? rule : `${rule.id}: ${rule.title}`}`);
}

function printGates(result) {
  const gates = result?.result?.gates ?? [];
  for (const item of gates) out(`  ${item.ok ? "PASS" : "FAIL"}  ${item.id}  ${item.detail ?? ""}`);
  if (result?.blocked) out(`  STOP  ${result.result?.stopReason ?? "pipeline stopped"}`);
  return !result?.blocked && gates.every((item) => item.ok);
}

async function commandInit(positionals, flags, lists) {
  const slug = positionals[0];
  if (!slug) throw new Error("Usage: waf init <slug> --name \"Addon Title\" --description \"...\" --must-have \"...\"");
  const name = String(flags.name ?? addonNameFromSlug(slug));
  const addonName = String(flags["addon-name"] ?? name.replace(/[^A-Za-z0-9_]/g, ""));
  if (!addonName) throw new Error("Addon name must contain at least one letter or digit");
  const mustHave = lists["must-have"] ?? [];
  const niceToHave = lists["nice-to-have"] ?? [];
  const { run: created, dir } = await newRun({
    name,
    slug,
    goal: flags.goal ?? flags.description ?? "",
    description: flags.description ?? flags.goal ?? "",
    mustHave,
    niceToHave,
    audience: flags.audience ?? "Forever players",
    scope: flags.scope ?? "small",
    addonDir: flags["addon-dir"] ?? path.join("addons", addonName),
    addonName,
    version: flags.version ?? "0.1.0",
    repo: flags.repo ?? null,
    curseProjectId: flags["curse-id"] ?? null,
  });
  created.addon.name = addonName;
  created.addon.title = name;
  await saveRun(created, dir);
  const gates = [
    { id: "name", ok: /^[A-Za-z][A-Za-z0-9_]*$/.test(addonName), detail: addonName },
    { id: "feature_spec", ok: String(created.featureSpec.description).length >= 10, detail: created.featureSpec.description },
    { id: "must_have", ok: mustHave.length > 0, detail: `${mustHave.length} acceptance criteria (recommended: at least 1)` },
    { id: "interface_target", ok: true, detail: "Interface 16001 (Forever)" },
    { id: "repo_mode", ok: true, detail: "independent repository per addon" },
  ];
  const finished = await finishStage(created.id, "intake", {
    status: gates.every((item) => item.ok) ? "passed" : "failed",
    gates,
    notes: "Intake captured by waf init",
  });
  if (flags.json) {
    json({ run: summary(finished.run), dir, gates });
  } else {
    out(`Created run ${created.id}`);
    out(`  ${dir}`);
    out(`  addon dir: ${created.addon.dir}`);
    printGates({ result: { gates } });
    out("");
    out(`Next: waf research ${created.id}`);
  }
  return gates.every((item) => item.ok);
}

async function commandStatus(positionals) {
  const id = positionals[0];
  if (!id) {
    const runs = await listRuns();
    if (!runs.length) return out("No runs yet. Create one: waf init <slug> ..."), true;
    for (const item of runs) {
      out(`${item.id}  [${item.status}]  next=${item.currentStage}  ${item.name}  v${item.addon.version}`);
    }
    return true;
  }
  const { run: loaded } = await loadRun(id);
  json(summary(loaded));
  return true;
}

async function commandNext(positionals) {
  const { run: loaded } = await loadRun(positionals[0]);
  const next = nextStage(loaded);
  if (!next) return out("All stages are complete."), true;
  out(`Next stage: ${next.stage} (${next.meta.title})`);
  out(`  ${next.meta.description}`);
  out(`  command: waf ${next.stage} ${loaded.id}`);
  return true;
}

async function commandStage(stage, positionals, flags, lists) {
  const all = stage === "document" && (flags.all === true || positionals[0] === "all");
  if (all) {
    const runs = await listRuns();
    if (!runs.length) {
      out("No runs to document.");
      return true;
    }
    let ok = true;
    for (const item of runs) {
      out(`\n=== document ${item.id} ===`);
      ok = printGates(await runStage(item.id, "document", flags)) && ok;
    }
    if (flags.json) json({ ok, stage, runs: runs.map((item) => item.id) });
    return ok;
  }
  const id = positionals[0];
  if (!id) throw new Error(`Usage: waf ${stage} <run-id>`);
  const stageFlags = { ...flags };
  if (lists["must-have"]?.length) stageFlags.mustHave = lists["must-have"];
  if (lists["nice-to-have"]?.length) stageFlags.niceToHave = lists["nice-to-have"];
  if (lists.notes?.length) stageFlags.notes = lists.notes;
  const result = await runStage(id, stage, stageFlags);
  const ok = printGates(result);
  if (flags.json) json({ ok, stage, run: result.run?.id, summary: result.result?.summary, gates: result.result?.gates });
  return ok;
}

async function recordFailure(id, flags) {
  // Never lose a failure: record it and its diagnosis before the agent moves on.
  out("\n=== document (recording the failure) ===");
  try {
    printGates(await runStage(id, "document", flags));
    out('Failure recorded in the vault. Search it before re-diagnosing: waf knowledge "<symptom>"');
  } catch (error) {
    out(`Could not record the failure in the vault: ${error.message}`);
  }
}

async function commandRunAll(positionals, flags, lists) {
  const id = positionals[0];
  if (!id) throw new Error("Usage: waf run <run-id> [--through document] [--live]");
  const { run: loaded } = await loadRun(id);
  const through = flags.through ?? "document";
  const startIndex = STAGES.findIndex((stage) => stage === summary(loaded).currentStage);
  const endIndex = STAGES.indexOf(through);
  if (endIndex < 0) throw new Error(`Unknown stage: ${through}`);
  for (const stage of STAGES.slice(Math.max(0, startIndex), endIndex + 1)) {
    if (stage === "intake") continue;
    out(`\n=== ${stage} ===`);
    let result;
    try {
      result = await runStage(id, stage, flags);
    } catch (error) {
      out(`Stage ${stage} threw: ${error.message}`);
      if (stage !== "document") await recordFailure(id, flags);
      return false;
    }
    const ok = printGates(result);
    if (!ok) {
      if (result.blocked) {
        out(`Pipeline stopped (not failed): ${result.result?.stopReason ?? "existing addon found"}`);
        out("Nothing was scaffolded or overwritten. Resolve the decision, then continue with waf next.");
        if (stage !== "document") await recordFailure(id, flags);
        return false;
      }
      out(`Stage ${stage} failed. Fix the gates, then re-run: waf ${stage} ${id}`);
      if (stage !== "document") await recordFailure(id, flags);
      return false;
    }
  }
  return true;
}

function firstLine(value) {
  return String(value ?? "").trim().split("\n").find(Boolean) ?? "";
}

function sandboxDenied(result) {
  return /EPERM|EACCES|operation not permitted/i.test(`${result.stderr ?? ""} ${result.stdout ?? ""}`);
}

/**
 * Report what actually works in this environment. A denied child process is a
 * sandbox property, not a broken installation: calling it a missing tool sent
 * people installing git/uv "to fix doctor" while the factory is designed to
 * work without spawning (HTTPS publishing, built-in fallback audit).
 */
async function commandDoctor() {
  const checks = [];
  const major = Number(process.version.replace(/^v/, "").split(".")[0]);
  checks.push({
    id: "node",
    status: major >= 20 ? "ok" : "fail",
    detail: `${process.version} (waf requires >=20)`,
  });
  const denials = [];
  const probes = [
    ["git", "git", ["--version"]],
    ["uv", "uv", ["--version"]],
    ["lua", "lua", ["-v"]],
    ["addon-auditor", "addon-auditor", ["--version"]],
  ];
  for (const [id, command, args] of probes) {
    const result = await run(command, args, { allowFailure: true, timeout: 20000 });
    if (result.ok) {
      checks.push({ id, status: "ok", detail: firstLine(result.stdout || result.stderr) || "installed" });
    } else if (sandboxDenied(result)) {
      denials.push(id);
      checks.push({
        id,
        status: "skip",
        detail: "child processes are denied by the DSH sandbox; HTTPS publishing and the fallback audit still work",
      });
    } else {
      checks.push({ id, status: "warn", detail: "not installed (optional; HTTPS publishing and the fallback audit are used)" });
    }
  }
  const auditor = await findAuditor();
  checks.push({
    id: "auditor_probe",
    status: auditor ? "ok" : "warn",
    detail: auditor ? [auditor.cmd, ...auditor.args].join(" ") : "fallback audit only",
  });
  const template = await exists(path.join(TEMPLATES_DIR, "addon", "__ADDON_NAME__.toc"));
  checks.push({ id: "template", status: template ? "ok" : "fail", detail: path.join(TEMPLATES_DIR, "addon") });
  const tokens = [
    ["github_token", "GITHUB_TOKEN", "set", "GITHUB_TOKEN not set (dry-run only)"],
    ["curseforge_token", "CF_API_TOKEN", "set (upload only)", "CF_API_TOKEN not set (dry-run only)"],
    [
      "curseforge_search_key",
      "CURSEFORGE_API_KEY",
      "set (search enabled)",
      "CURSEFORGE_API_KEY not set (research covers GitHub + directory only; coverage stays partial)",
    ],
  ];
  for (const [id, name, whenSet, whenMissing] of tokens) {
    checks.push({ id, status: process.env[name] ? "ok" : "warn", detail: process.env[name] ? whenSet : whenMissing });
  }
  checks.push({
    id: "forever_install",
    status: process.env.WOW_FOREVER_PATH ? "ok" : "warn",
    detail: process.env.WOW_FOREVER_PATH ?? "WOW_FOREVER_PATH not set (optional)",
  });
  const skills = await checkSkills();
  checks.push({
    id: "skills",
    status: skills.ok ? "ok" : "warn",
    detail: skills.ok
      ? `${skills.installed.length} installed copies match ${skills.dest}`
      : [
          skills.missing.length ? `missing ${skills.missing.length}` : "",
          skills.drifted.length ? `drifted ${skills.drifted.length}` : "",
        ]
          .filter(Boolean)
          .join(", ") + ` — run: waf skills install --force`,
  });
  const summary = checks.reduce((acc, item) => {
    acc[item.status] = (acc[item.status] ?? 0) + 1;
    return acc;
  }, {});
  if (process.argv.includes("--json")) {
    json({ checks: checks.map((item) => ({ ...item, ok: item.status === "ok" })), summary, platform: FOREVER });
  } else {
    out("waf doctor");
    for (const item of checks) out(`  ${item.status.toUpperCase().padEnd(5)} ${item.id.padEnd(20)} ${item.detail}`);
    if (denials.length) {
      out("");
      out(`  note: ${denials.join(", ")} could not be spawned because this session runs inside the DSH sandbox.`);
      out("  This is expected, not a broken installation: the factory uses HTTPS APIs and the fallback audit.");
    }
    out("");
    out("Optional external audit: install addon-auditor (Python) or continue with the built-in fallback audit.");
  }
  return checks.every((item) => item.status !== "fail");
}

async function commandAudit(positionals, flags) {
  const target = positionals[0];
  if (!target) throw new Error("Usage: waf audit <addon-dir>");
  const report = await auditAddon(path.resolve(target));
  if (flags.json) json(report);
  else {
    out(`audit ${report.ok ? "PASS" : "FAIL"} (${report.mode ?? (report.available ? "external" : "fallback")})`);
    for (const item of report.errors) out(`  ERROR ${item.rule ?? ""} ${item.file ?? ""}:${item.line ?? ""} ${item.message}`);
    for (const item of report.warnings) out(`  WARN  ${item.rule ?? ""} ${item.file ?? ""}:${item.line ?? ""} ${item.message}`);
    if (report.message) out(`  note: ${report.message}`);
  }
  return report.ok;
}

async function commandKnowledge(positionals, flags) {
  const query = [...positionals, flags.query].filter(Boolean).join(" ").trim();
  if (!query) throw new Error('Usage: waf knowledge "<symptom or keyword>" [--limit 20] [--json]');
  const results = await searchKnowledge(query, { limit: Number(flags.limit ?? 20), vaultDir: flags.vault });
  if (flags.json) {
    json({ query, results });
    return true;
  }
  out(`knowledge "${query}": ${results.length} matches`);
  for (const item of results) {
    out(`  [${item.type}] ${item.title}`);
    out(`    ${item.file}`);
    out(`    ${item.snippet}`);
  }
  return true;
}

async function commandCheckDuplicate(flags, lists) {
  const name = String(flags.name ?? "").trim();
  if (!name) throw new Error('check-duplicate needs --name "Title"');
  const requirement = {
    name,
    description: String(flags.description ?? ""),
    mustHave: lists["must-have"] ?? [],
  };
  const research = await researchExistingAddons(requirement, {
    query: flags.query,
    maxPages: Number(flags["directory-pages"] ?? 6),
  });
  const payload = {
    name,
    duplicateRisk: research.duplicateRisk,
    stopRecommended: research.stopRecommended,
    coverage: research.coverage,
    terms: research.terms,
    queries: research.queries,
    closest: research.closest,
    top: research.candidates.slice(0, 5).map((item) => ({
      name: item.name,
      url: item.url,
      source: item.source,
      forever: item.supportsForever,
      risk: item.relevance?.risk ?? "low",
    })),
    sources: research.sources,
    recommendation: research.stopRecommended
      ? `STOP: ${research.closest?.[0]?.name ?? "an existing addon"} already looks like this idea. Use it, open a PR, or fork it instead of building a duplicate.`
      : research.coverage === "partial"
        ? `No close match in the covered sources, but these sources were unavailable: ${research.sources
            .filter((source) => !source.ok)
            .map((source) => source.source)
            .filter((value, index, all) => all.indexOf(value) === index)
            .join(", ")}. This is not proof of uniqueness; check them manually before building.`
        : "No close match found. Building looks justified.",
  };
  if (flags.json) return json(payload), !payload.stopRecommended;
  out(`${name}: duplicateRisk=${payload.duplicateRisk} coverage=${payload.coverage}`);
  for (const item of payload.top) out(`  ${item.risk.padEnd(6)}  ${item.name}  ${item.url ?? ""}`);
  out(payload.recommendation);
  return !payload.stopRecommended;
}

async function commandSkills(positionals, flags) {
  const action = positionals[0] ?? "list";
  if (action === "list") {
    const skills = await listSkills();
    const validation = await validateSkills();
    if (flags.json) return json({ skills, problems: validation.problems, ok: validation.ok }), true;
    out(`skills (source ${ROOT}/skills): ${skills.length}`);
    for (const item of skills) {
      out(`  ${item.name.padEnd(26)} ${String(item.files).padStart(2)} file(s)  ${item.description.slice(0, 70)}`);
    }
    for (const problem of validation.problems) out(`  PROBLEM ${problem.skill ?? "skills"}: ${problem.problem}`);
    return validation.ok;
  }
  if (action === "check") {
    const result = await checkSkills({ dest: flags.dest });
    if (flags.json) return json(result), result.ok;
    out(`skills check: ${result.ok ? "OK" : "DRIFT"}`);
    out(`  source: ${result.source}`);
    out(`  dest:   ${result.dest}`);
    out(`  matching: ${result.installed.length}`);
    if (result.missing.length) out(`  missing:  ${result.missing.join(", ")}`);
    for (const item of result.drifted) out(`  drifted:  ${item.name} (${item.files} installed files, ${item.expectedFiles} expected)`);
    if (result.manifest) out(`  manifest: v${result.manifest.version ?? "?"} from ${result.manifest.installedAt ?? "?"}`);
    if (!result.ok) out("  fix: waf skills install --force");
    return result.ok;
  }
  if (action === "install") {
    const result = await installSkills({ dest: flags.dest, force: Boolean(flags.force) });
    if (flags.json) return json(result), result.ok;
    out(`skills install -> ${result.dest}`);
    out(`  new:       ${result.installed.join(", ") || "-"}`);
    out(`  updated:   ${result.updated.join(", ") || "-"}`);
    out(`  unchanged: ${result.unchanged.length}`);
    for (const item of result.skipped) out(`  skipped:   ${item.name} (${item.reason})`);
    return result.ok;
  }
  throw new Error("Usage: waf skills list|check|install [--dest <dir>] [--force] [--json]");
}

async function commandDocs(positionals, flags) {
  const action = positionals[0] ?? "check";
  if (action === "sync") {
    const result = await syncDocs();
    if (flags.json) json(result);
    else for (const file of result.written) out(`  wrote ${file}`);
    return true;
  }
  if (action === "check") {
    const result = await checkDocs();
    if (flags.json) json(result);
    else {
      out(`docs check: ${result.ok ? "OK" : "DRIFT"}`);
      for (const item of result.files) out(`  ${item.status === "ok" ? "OK   " : item.status.toUpperCase().padEnd(5)} ${item.path}`);
      if (!result.ok) out("  fix: waf docs sync");
    }
    return result.ok;
  }
  throw new Error("Usage: waf docs sync|check [--json]");
}

function readResponses(raw, skill) {
  if (Array.isArray(raw)) return raw;
  if (raw?.skills?.[skill]?.responses) return raw.skills[skill].responses;
  if (raw?.skills?.[skill]) return raw.skills[skill];
  if (raw?.responses) return raw.responses;
  if (raw?.cases) return raw.cases;
  return raw;
}

async function commandEval(positionals, flags) {
  const action = positionals[0];
  const suites = await listEvalSuites();
  if (!action || action === "--list" || action === "list") {
    if (flags.json) return json({ suites: suites.map(({ skill, file, suite, ok, problems }) => ({ skill, file, ok, problems, cases: suite?.cases.length ?? 0 })) }), suites.every((item) => item.ok);
    out(`skill evals: ${suites.length} suite(s), ${suites.reduce((sum, item) => sum + (item.suite?.cases.length ?? 0), 0)} case(s)`);
    for (const item of suites) {
      out(`  ${item.skill.padEnd(26)} ${String(item.suite?.cases.length ?? 0).padStart(2)} case(s)  ${item.ok ? "OK" : "INVALID"}`);
      for (const problem of item.problems) out(`    PROBLEM ${problem}`);
    }
    return suites.every((item) => item.ok);
  }
  if (action === "check") {
    if (flags.json) return json({ ok: suites.every((item) => item.ok), problems: suites.flatMap((item) => item.problems.map((problem) => ({ skill: item.skill, problem }))) }), suites.every((item) => item.ok);
    const invalid = suites.filter((item) => !item.ok);
    out(`eval check: ${invalid.length ? "INVALID" : "OK"} (${suites.length} suites)`);
    for (const item of invalid) for (const problem of item.problems) out(`  ${item.skill}: ${problem}`);
    return invalid.length === 0;
  }
  const suite = suites.find((item) => item.skill === action || item.file === action);
  if (!suite) throw new Error(`Unknown eval suite: ${action} (see waf eval --list)`);
  if (!suite.ok) throw new Error(`Invalid eval suite ${suite.skill}: ${suite.problems.join("; ")}`);
  if (!flags.responses) throw new Error("Usage: waf eval <skill> --responses <file.json>");
  const raw = JSON.parse(await fs.readFile(path.resolve(flags.responses), "utf8"));
  const score = scoreSuite(suite.suite, readResponses(raw, suite.skill));
  if (flags.json) return json(score), score.failed === 0;
  out(formatScore(score));
  return score.failed === 0;
}

function usage() {
  out(`waf — World of Warcraft: Forever addon factory

Usage:
  waf init <slug> --name "Title" --description "..." --must-have "..." [--must-have "..."]
  waf list
  waf status [run-id]
  waf next <run-id>
  waf research <run-id> [--query "..."] [--no-github] [--no-curseforge] [--allow-empty] [--allow-partial]
  waf analysis <run-id> [--build --reason "why this must be new"]
  waf check-duplicate --name "Title" [--description "..."] [--must-have "..."] [--query "..."] [--json]
  waf develop <run-id> [--scaffold] [--source <dir>] [--force] [--no-git-init]
  waf test <run-id> [--strict]
  waf version <run-id> [--bump patch|minor|major|prerelease] [--set x.y.z] [--tag] [--notes "..."]
  waf deploy <run-id> [--live] [--owner <gh-user>] [--repo <name>] [--curse-id <id>]
                      [--first-upload-manual] [--manual-upload-confirmed]
  waf verify <run-id>
  waf document <run-id> [--vault <dir>]
  waf document --all [--vault <dir>]     # rebuild documentation for every run
  waf knowledge "<symptom or keyword>" [--limit 20] [--json]
  waf run <run-id> [--through document] [--live]
  waf audit <addon-dir> [--json]
  waf platform
  waf doctor [--json]
  waf skills list|check|install [--dest <dir>] [--force] [--json]
  waf eval --list|check [--json]
  waf eval <skill> --responses <file> [--json]
  waf docs sync|check [--json]
  waf mcp

Stages: ${STAGES.join(" -> ")}
Deploy is a dry-run unless --live is passed. CurseForge first upload must be manual.
`);
}

async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const { positionals, flags, lists } = parseArgs(argv);
  const command = positionals.shift();
  if (!command || command === "help" || command === "--help" || command === "-h") return usage(), true;

  if (command === "platform") return printPlatform(), true;
  if (command === "init") return commandInit(positionals, flags, lists);
  if (command === "list") {
    const runs = await listRuns();
    if (flags.json) return json(runs), true;
    if (!runs.length) return out("No runs yet."), true;
    for (const item of runs) out(`${item.id}  [${item.status}]  next=${item.currentStage}  ${item.name}  v${item.addon.version}`);
    return true;
  }
  if (command === "status") return commandStatus(positionals);
  if (command === "next") return commandNext(positionals);
  if (command === "doctor") return commandDoctor();
  if (command === "skills") return commandSkills(positionals, flags);
  if (command === "eval") return commandEval(positionals, flags);
  if (command === "docs") return commandDocs(positionals, flags);
  if (command === "check-duplicate") return commandCheckDuplicate(flags, lists);
  if (command === "audit") return commandAudit(positionals, flags);
  if (command === "knowledge") return commandKnowledge(positionals, flags);
  if (command === "mcp") {
    out(path.join(ROOT, "mcp-server", "server.mjs"));
    return true;
  }
  if (command === "run") return commandRunAll(positionals, flags, lists);
  if (STAGE_ALIASES.has(command)) return commandStage(command, positionals, flags, lists);

  usage();
  throw new Error(`Unknown command: ${command}`);
}

main()
  .then((ok) => {
    process.exitCode = ok ? 0 : 1;
  })
  .catch((error) => {
    process.stderr.write(`waf: ${error.message}\n`);
    process.exitCode = 1;
  });
