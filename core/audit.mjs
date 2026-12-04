import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { lintLuaDir, validateXmlDir } from "./lua.mjs";
import { parseAddonDir } from "./toc.mjs";
import { exists, nowIso, run } from "./util.mjs";

let cachedHelp = null;

export async function findAuditor() {
  if (process.env.ADDON_AUDITOR_BIN) return { cmd: process.env.ADDON_AUDITOR_BIN, args: [] };
  const probes = [
    { cmd: "addon-auditor", args: [] },
    { cmd: "uv", args: ["tool", "run", "addon-auditor"] },
  ];
  for (const probe of probes) {
    const result = await run(probe.cmd, [...probe.args, "--version"], { allowFailure: true, timeoutMs: 60_000 });
    if (result.ok) return probe;
  }
  return null;
}

async function auditorHelp(auditor) {
  if (cachedHelp) return cachedHelp;
  const result = await run(auditor.cmd, [...auditor.args, "audit", "--help"], { allowFailure: true, timeoutMs: 60_000 });
  cachedHelp = result.stdout + result.stderr;
  return cachedHelp;
}

function parseSarif(sarif) {
  const findings = [];
  for (const runResult of sarif.runs ?? []) {
    const rules = new Map((runResult.tool?.driver?.rules ?? []).map((rule) => [rule.id, rule]));
    for (const result of runResult.results ?? []) {
      const rule = rules.get(result.ruleId) ?? {};
      const location = result.locations?.[0]?.physicalLocation;
      findings.push({
        id: result.ruleId,
        severity: mapSeverity(result.level ?? rule.defaultConfiguration?.level),
        problem: result.message?.text ?? rule.shortDescription?.text ?? result.ruleId,
        file: location?.artifactLocation?.uri ?? null,
        line: location?.region?.startLine ?? null,
        requiredFix: rule.help?.text ?? rule.fullDescription?.text ?? null,
      });
    }
  }
  return findings;
}

function mapSeverity(level) {
  if (level === "error") return "high";
  if (level === "warning") return "medium";
  if (level === "note") return "low";
  return "medium";
}

function parseMarkdown(text) {
  const findings = [];
  const lines = String(text).split(/\r?\n/);
  let severity = "medium";
  for (const line of lines) {
    if (/^#+\s*.*(error|critical|blocker)/i.test(line)) severity = "blocker";
    else if (/^#+\s*.*warning/i.test(line)) severity = "medium";
    else if (/^#+\s*.*info|note/i.test(line)) severity = "low";
    const match = line.match(/^\s*[-*]\s*\[?(error|warning|info|critical|high|medium|low)?\]?\s*`?([A-Z0-9_-]{3,})`?\s*[:\-–]\s*(.+)$/i);
    if (match) {
      findings.push({
        id: match[2],
        severity: mapSeverity(match[1]?.toLowerCase()),
        problem: match[3].trim(),
        file: null,
        line: null,
      });
    }
  }
  const count = (label) => Number((text.match(new RegExp(`(\\d+)\\s+${label}`, "i")) ?? [])[1] ?? 0);
  return { findings, summary: { errors: count("errors?"), warnings: count("warnings?") } };
}

export async function runAddonAuditor(dir, options = {}) {
  const auditor = await findAuditor();
  const startedAt = nowIso();
  if (!auditor) {
    return {
      ok: false,
      available: false,
      startedAt,
      finishedAt: nowIso(),
      message: "addon-auditor is not installed; run `uv tool install addon-auditor` or set ADDON_AUDITOR_BIN",
      findings: [],
      errors: [],
      warnings: [],
    };
  }
  const help = await auditorHelp(auditor);
  const formats = ["json", "sarif"].filter((format) => help.includes(format));
  const tmp = path.join(os.tmpdir(), `waf-audit-${process.pid}-${Date.now()}`);
  const attempts = [];
  for (const format of formats.length ? formats : ["markdown"]) {
    const ext = format === "markdown" ? "md" : format;
    const out = `${tmp}.${ext}`;
    const args = [...auditor.args, "audit", dir, "--format", format, "-o", out];
    const result = await run(auditor.cmd, args, { allowFailure: true, timeoutMs: 180_000 });
    attempts.push({ format, code: result.code, stderr: result.stderr.slice(0, 500) });
    let text = result.stdout;
    if (await exists(out)) text = await fs.readFile(out, "utf8");
    if (!text) continue;
    try {
      if (format === "json") {
        const data = JSON.parse(text);
        const findings = data.findings ?? data.issues ?? [];
        return finalize(findings, data.summary, text, startedAt, "json");
      }
      if (format === "sarif") {
        const findings = parseSarif(JSON.parse(text));
        return finalize(findings, null, text, startedAt, "sarif");
      }
      const parsed = parseMarkdown(text);
      return finalize(parsed.findings, parsed.summary, text, startedAt, "markdown", result.code);
    } catch (error) {
      attempts.push({ format, parseError: error.message });
    }
  }
  return {
    ok: false,
    available: true,
    startedAt,
    finishedAt: nowIso(),
    message: `addon-auditor produced no parseable output. Attempts: ${JSON.stringify(attempts)}`,
    findings: [],
    errors: [],
    warnings: [],
  };
}

function finalize(findings, summary, raw, startedAt, format, exitCode = 0) {
  const normalized = findings.map((finding) => ({
    id: finding.id ?? finding.rule ?? finding.code ?? "UNKNOWN",
    severity: finding.severity ?? "medium",
    problem: finding.problem ?? finding.message ?? finding.description ?? "",
    file: finding.file ?? finding.path ?? null,
    line: finding.line ?? finding.location?.line ?? null,
    requiredFix: finding.requiredFix ?? finding.fix ?? finding.remediation ?? null,
  }));
  const errors = normalized.filter((finding) => ["blocker", "high", "error", "critical"].includes(String(finding.severity).toLowerCase()));
  const warnings = normalized.filter((finding) => ["medium", "warning", "low", "info", "note"].includes(String(finding.severity).toLowerCase()));
  return {
    ok: errors.length === 0 && (exitCode === 0 || exitCode === 1),
    available: true,
    startedAt,
    finishedAt: nowIso(),
    format,
    exitCode,
    summary: summary ?? { errors: errors.length, warnings: warnings.length },
    findings: normalized,
    errors,
    warnings,
    raw: raw.length > 200_000 ? `${raw.slice(0, 200_000)}\n[truncated]` : raw,
  };
}

/** Offline fallback so the test gate still has teeth without external tools. */
export async function fallbackAudit(dir) {
  const toc = await parseAddonDir(dir, { profile: "forever" });
  const lua = await lintLuaDir(dir);
  const xml = await validateXmlDir(dir);
  const errors = [
    ...toc.errors.map((error) => ({ id: error.code, severity: "blocker", problem: error.message, file: error.file ?? null })),
    ...lua.errors.map((error) => ({ id: error.code, severity: "high", problem: error.message, file: error.file ?? null, line: error.line ?? null })),
    ...xml.errors.map((error) => ({ id: error.code, severity: "high", problem: error.message, file: error.file ?? null })),
  ];
  const warnings = [
    ...toc.warnings.map((warning) => ({ id: warning.code, severity: "medium", problem: warning.message, file: warning.file ?? null })),
    ...lua.warnings.map((warning) => ({ id: warning.code, severity: "low", problem: warning.message, file: warning.file ?? null, line: warning.line ?? null })),
  ];

  const luaFiles = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const sources = [];
  for (const entry of luaFiles) {
    if (entry.isFile() && entry.name.endsWith(".lua")) {
      sources.push(await fs.readFile(path.join(dir, entry.name), "utf8"));
    }
  }
  const source = sources.join("\n");
  if (toc.meta?.savedVariables?.length && !/ADDON_LOADED/.test(source)) {
    warnings.push({
      id: "SAVEDVARS_NO_LOAD_HANDLER",
      severity: "medium",
      problem: "SavedVariables are declared but no ADDON_LOADED handler initialises them",
      file: null,
    });
  }
  if (/\b(UnitHealth|UnitPower|UnitHealthMax)\s*\(/.test(source) && !/issecretvalue/.test(source)) {
    warnings.push({
      id: "SECRET_VALUE_GUARD_MISSING",
      severity: "medium",
      problem: "Combat values are read but issecretvalue() is never used; arithmetic on secret values errors on Forever",
      file: null,
    });
  }
  if (/\bGetRealmID\s*\(|\bGetRealmName\s*\(/.test(source)) {
    const realmFallback = /realm\s*==\s*""|realm\s*=\s*"Forever"/.test(source);
    if (!realmFallback) {
      warnings.push({
        id: "REALM_ID_BLANK",
        severity: "low",
        problem: "GetRealmID/GetRealmName can return blank on Forever; provide a fallback key",
        file: null,
      });
    }
  }
  return {
    ok: errors.length === 0,
    available: false,
    mode: "fallback",
    startedAt: nowIso(),
    finishedAt: nowIso(),
    findings: [...errors, ...warnings],
    errors,
    warnings,
    toc,
    lua,
    xml,
  };
}

export async function auditAddon(dir) {
  const result = await runAddonAuditor(dir);
  if (result.available) return result;
  const fallback = await fallbackAudit(dir);
  return {
    ...fallback,
    message: result.message,
    external: result,
  };
}
