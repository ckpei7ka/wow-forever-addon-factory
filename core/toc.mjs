import { promises as fs } from "node:fs";
import path from "node:path";
import { FOREVER } from "./forever.mjs";
import { exists } from "./util.mjs";

const INTERFACE_RE = /^\d{4,6}$/;

export function isSemver(value) {
  return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
    String(value ?? "").trim(),
  );
}

export function parseTocText(text, fileName = "Addon.toc") {
  const directives = [];
  const files = [];
  const errors = [];
  const warnings = [];
  const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    const lineNo = index + 1;
    if (!line) return;
    if (line.startsWith("##")) {
      const match = line.match(/^##\s*([^:]+?)\s*:\s*(.*)$/);
      if (!match) {
        errors.push({ code: "TOC_BAD_DIRECTIVE", line: lineNo, message: `Malformed directive: ${line}` });
        return;
      }
      directives.push({ key: match[1].trim(), value: match[2].trim(), line: lineNo });
      return;
    }
    if (line.startsWith("#")) return;

    // A file entry can carry inline loading directives: "Path.lua [AllowLoadGameType camelot]"
    const withoutDirectives = line.replace(/\[[^\]]*\]/g, "").trim();
    if (!withoutDirectives) return;
    files.push({ path: withoutDirectives.replace(/\\/g, "/"), line: lineNo });
  });

  const last = (key) => {
    const found = directives.filter((item) => item.key.toLowerCase() === key.toLowerCase());
    return found.length ? found[found.length - 1].value : undefined;
  };
  const all = (key) =>
    directives.filter((item) => item.key.toLowerCase() === key.toLowerCase()).map((item) => item.value);

  const interfaceValues = [];
  for (const item of directives) {
    if (/^interface$/i.test(item.key) || /^interface-/i.test(item.key)) {
      for (const part of item.value.split(",")) {
        const value = Number(part.trim());
        if (Number.isInteger(value)) interfaceValues.push({ value, key: item.key });
        else if (part.trim()) warnings.push({ code: "TOC_INTERFACE_NOT_NUMBER", line: item.line, message: `Non-numeric Interface value: ${part.trim()}` });
      }
    }
  }

  const meta = {
    title: last("Title"),
    notes: last("Notes"),
    author: last("Author"),
    version: last("Version"),
    savedVariables: (last("SavedVariables") ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    savedVariablesPerCharacter: (last("SavedVariablesPerCharacter") ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    dependencies: (last("Dependencies") ?? last("RequiredDeps") ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    optionalDeps: (last("OptionalDeps") ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    loadOnDemand: /^1$/.test(last("LoadOnDemand") ?? "") || /^true$/i.test(last("LoadOnDemand") ?? ""),
    defaultState: last("DefaultState"),
    category: last("Category"),
    iconTexture: last("IconTexture"),
    curseProjectId: last("X-Curse-Project-ID"),
    wowiId: last("X-WoWI-ID"),
    wagoId: last("X-Wago-ID"),
    interfaceNumbers: [...new Set(interfaceValues.map((item) => item.value))],
    interfaceKeys: [...new Set(interfaceValues.map((item) => item.key))],
    raw: Object.fromEntries(directives.map((item) => [item.key, item.value])),
    duplicates: Object.fromEntries(
      Object.entries(
        directives.reduce((acc, item) => {
          acc[item.key] = (acc[item.key] ?? 0) + 1;
          return acc;
        }, {}),
      ).filter(([, count]) => count > 1),
    ),
  };

  return { fileName, directives, files, errors, warnings, meta };
}

export function detectProfile(meta) {
  const values = meta.interfaceNumbers ?? [];
  if (values.includes(FOREVER.interface) || meta.interfaceKeys?.some((key) => /camelot/i.test(key))) {
    return "forever";
  }
  if (values.some((value) => value >= 120000)) return "mainline";
  if (values.some((value) => value >= 110000 && value < 120000)) return "classic";
  if (values.some((value) => value >= 10000 && value < 110000)) return "classic";
  return "unknown";
}

export async function findTocFiles(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".toc"))
    .map((entry) => path.join(dir, entry.name))
    .sort((a, b) => {
      const aCamelot = /_camelot\.toc$/i.test(a) ? 1 : 0;
      const bCamelot = /_camelot\.toc$/i.test(b) ? 1 : 0;
      return aCamelot - bCamelot || a.localeCompare(b);
    });
}

export async function parseAddonDir(dir, options = {}) {
  const { requireInterface = true, profile = "forever" } = options;
  const errors = [];
  const warnings = [];
  const tocPaths = await findTocFiles(dir);
  if (!tocPaths.length) {
    return {
      ok: false,
      errors: [{ code: "TOC_MISSING", message: `No .toc file in ${dir}` }],
      warnings,
      tocs: [],
      meta: null,
      files: [],
      profile: "unknown",
    };
  }

  const folderName = path.basename(path.resolve(dir));
  const tocs = [];
  for (const tocPath of tocPaths) {
    const text = await fs.readFile(tocPath, "utf8");
    const parsed = parseTocText(text, path.basename(tocPath));
    parsed.path = tocPath;
    parsed.files = parsed.files.map((file) => ({ ...file, full: path.join(dir, file.path) }));
    parsed.missingFiles = [];
    for (const file of parsed.files) {
      if (!file.path || file.path.includes("..") || path.isAbsolute(file.path)) {
        parsed.errors.push({ code: "TOC_BAD_FILE_PATH", line: file.line, message: `Illegal file path: ${file.path}` });
        continue;
      }
      if (!/\.(lua|xml)$/i.test(file.path)) {
        parsed.warnings.push({ code: "TOC_UNEXPECTED_FILE_TYPE", line: file.line, message: `Unexpected file type: ${file.path}` });
      }
      if (!(await exists(file.full))) {
        parsed.missingFiles.push(file.path);
        parsed.errors.push({ code: "TOC_FILE_MISSING", line: file.line, message: `Listed file does not exist: ${file.path}` });
      }
    }
    const seen = new Set();
    for (const file of parsed.files) {
      const key = file.path.toLowerCase();
      if (seen.has(key)) {
        parsed.errors.push({ code: "TOC_DUPLICATE_FILE", line: file.line, message: `Duplicate file: ${file.path}` });
      }
      seen.add(key);
    }
    parsed.profile = detectProfile(parsed.meta);
    parsed.isCamelotSuffix = /_camelot\.toc$/i.test(parsed.fileName);
    parsed.isAuxiliary = parsed.isCamelotSuffix;

    if (requireInterface && !parsed.meta.interfaceNumbers.length) {
      parsed.errors.push({ code: "TOC_INTERFACE_MISSING", message: `${parsed.fileName}: no ## Interface directive` });
    }
    if (profile === "forever" && !parsed.isAuxiliary) {
      const supportsForever =
        parsed.meta.interfaceNumbers.includes(FOREVER.interface) ||
        parsed.meta.interfaceKeys.some((key) => /camelot/i.test(key)) ||
        parsed.isCamelotSuffix;
      if (!supportsForever) {
        parsed.errors.push({
          code: "TOC_NOT_FOREVER",
          message: `${parsed.fileName}: Interface ${parsed.meta.interfaceNumbers.join(", ") || "(none)"} does not include 16001 or Interface-Camelot`,
        });
      }
    }
    if (!parsed.meta.version) {
      parsed.warnings.push({ code: "TOC_VERSION_MISSING", message: `${parsed.fileName}: ## Version is missing` });
    } else if (!isSemver(parsed.meta.version)) {
      parsed.warnings.push({ code: "TOC_VERSION_NOT_SEMVER", message: `${parsed.fileName}: Version "${parsed.meta.version}" is not semver` });
    }
    if (parsed.meta.version && parsed.meta.version.length > 64) {
      parsed.errors.push({ code: "TOC_VERSION_TOO_LONG", message: "Version exceeds 64 characters" });
    }
    if (!parsed.meta.title) {
      parsed.errors.push({ code: "TOC_TITLE_MISSING", message: `${parsed.fileName}: ## Title is missing` });
    }
    for (const name of [...parsed.meta.savedVariables, ...parsed.meta.savedVariablesPerCharacter]) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        parsed.errors.push({ code: "TOC_SAVEDVAR_INVALID", message: `SavedVariables name is not a Lua identifier: ${name}` });
      }
    }
    if (parsed.meta.curseProjectId != null && !/^\d+$/.test(parsed.meta.curseProjectId)) {
      parsed.warnings.push({ code: "TOC_CF_ID_INVALID", message: `X-Curse-Project-ID is not numeric: ${parsed.meta.curseProjectId}` });
    }
    for (const line of text.split(/\r?\n/)) {
      if (line.length > 1024) {
        parsed.warnings.push({ code: "TOC_LINE_TOO_LONG", message: `Line longer than 1024 chars: ${line.slice(0, 60)}...` });
        break;
      }
    }
    tocs.push(parsed);
    errors.push(...parsed.errors.map((error) => ({ ...error, file: parsed.fileName })));
    warnings.push(...parsed.warnings.map((warning) => ({ ...warning, file: parsed.fileName })));
  }

  const main = tocs.find((toc) => !toc.isCamelotSuffix) ?? tocs[0];
  if (main && !tocs.some((toc) => path.basename(toc.fileName, ".toc").toLowerCase() === folderName.toLowerCase())) {
    warnings.push({
      code: "TOC_FOLDER_MISMATCH",
      message: `Folder "${folderName}" does not match any TOC base name (${tocs.map((toc) => toc.fileName).join(", ")})`,
    });
  }

  const interfaceNumbers = [...new Set(tocs.flatMap((toc) => toc.meta.interfaceNumbers))];
  const resolvedProfile = tocs.some((toc) => toc.profile === "forever") ? "forever" : main?.profile ?? "unknown";
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    tocs,
    main,
    meta: main?.meta ?? null,
    files: tocs.flatMap((toc) => toc.files),
    interfaceNumbers,
    profile: resolvedProfile,
    folderName,
  };
}

export function resolvePackageName(parsed, fallbackDir) {
  const meta = parsed?.meta ?? {};
  if (meta.raw?.["Package-As"]) return meta.raw["Package-As"];
  const tocBase = parsed?.main ? path.basename(parsed.main.fileName, ".toc") : null;
  return tocBase || fallbackDir;
}
