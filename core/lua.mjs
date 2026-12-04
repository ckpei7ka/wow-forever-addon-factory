import { promises as fs } from "node:fs";
import path from "node:path";
import luaparse from "luaparse";
import { walk } from "./util.mjs";

const FORBIDDEN_PATTERNS = [
  { re: /\bloadstring\s*\(/, code: "LUA_LOADSTRING", message: "loadstring() is forbidden in addons (arbitrary code execution)", severity: "error" },
  { re: /\bload\s*\(/, code: "LUA_LOAD", message: "load() is forbidden in addons", severity: "error" },
  { re: /\bsetfenv\s*\(/, code: "LUA_SETFENV", message: "setfenv() taints execution; avoid it", severity: "error" },
  { re: /\bgetfenv\s*\(/, code: "LUA_GETFENV", message: "getfenv() is deprecated and taints execution", severity: "warning" },
  { re: /\bRunScript\s*\(/, code: "LUA_RUNSCRIPT", message: "RunScript() executes arbitrary strings; forbidden", severity: "error" },
  { re: /\bSecureCmdOptionParse\s*\(/, code: "LUA_SECURE_CMD", message: "Review SecureCmdOptionParse usage for taint", severity: "warning" },
  { re: /\bstring\.dump\s*\(/, code: "LUA_STRING_DUMP", message: "string.dump is not available in WoW's Lua sandbox", severity: "error" },
  { re: /\bcoroutine\.wrap\s*\(/, code: "LUA_COROUTINE_WRAP", message: "coroutine.wrap is not available in WoW", severity: "error" },
  { re: /\bos\.(execute|exit|remove|rename|time)\b/, code: "LUA_OS_LIB", message: "os library is restricted in WoW", severity: "error" },
  { re: /\bio\.(open|popen|write)\b/, code: "LUA_IO_LIB", message: "io library is not available in WoW", severity: "error" },
  { re: /\brequire\s*\(/, code: "LUA_REQUIRE", message: "require() does not exist in WoW addons", severity: "error" },
  { re: /\bpackage\.(path|loaded|cpath)\b/, code: "LUA_PACKAGE_LIB", message: "package library is not available in WoW", severity: "error" },
];

export async function lintLuaFile(file) {
  const source = await fs.readFile(file, "utf8");
  const errors = [];
  const warnings = [];

  // Scan source patterns before parsing: a syntax error on one line must not
  // hide a forbidden API on another (e.g. loadstring + a 5.2-only operator).
  const lines = source.split(/\r?\n/);
  for (const pattern of FORBIDDEN_PATTERNS) {
    lines.forEach((line, index) => {
      if (line.trimStart().startsWith("--")) return;
      if (pattern.re.test(line)) {
        const target = pattern.severity === "error" ? errors : warnings;
        target.push({ code: pattern.code, line: index + 1, message: pattern.message });
      }
    });
  }

  let ast = null;
  try {
    ast = luaparse.parse(source, {
      luaVersion: "5.1",
      comments: false,
      scope: false,
      locations: true,
      ranges: false,
    });
  } catch (error) {
    errors.push({
      code: "LUA_SYNTAX",
      line: error.line ?? error.index ?? null,
      message: error.message,
    });
  }

  // Lua 5.1 does not allow goto/labels, integer division, bitwise operators or \z escapes.
  if (/\bgoto\s+[A-Za-z_]/.test(source)) {
    errors.push({ code: "LUA_GOTO", message: "goto is not valid in Lua 5.1" });
  }
  if (/[^/]\/\/[^/]/.test(source.replace(/--\[\[[\s\S]*?\]\]/g, ""))) {
    warnings.push({ code: "LUA_INTEGER_DIVISION", message: "// operator is not valid in Lua 5.1" });
  }
  if (!ast && !errors.some((error) => error.code === "LUA_SYNTAX")) {
    warnings.push({ code: "LUA_AST_MISSING", message: "Parser produced no AST" });
  }
  return { file, errors, warnings, ok: errors.length === 0 };
}

export async function lintLuaDir(dir) {
  // tools/ holds developer scripts (smoke harness, generators) that never ship
  // in the addon zip and may legitimately use host-only APIs such as os.exit.
  const files = (await walk(dir, { ignore: [".git/**", "Libs/**", "libs/**", "tools/**", "**/*.min.lua"] }))
    .filter((entry) => entry.name.toLowerCase().endsWith(".lua"))
    .sort((a, b) => a.rel.localeCompare(b.rel));
  const results = [];
  for (const entry of files) {
    results.push(await lintLuaFile(entry.full));
  }
  const errors = results.flatMap((result) =>
    result.errors.map((error) => ({ ...error, file: path.relative(dir, result.file).split(path.sep).join("/") })),
  );
  const warnings = results.flatMap((result) =>
    result.warnings.map((warning) => ({ ...warning, file: path.relative(dir, result.file).split(path.sep).join("/") })),
  );
  return { ok: errors.length === 0, errors, warnings, files: results.length };
}

/** Minimal well-formedness check for WoW XML (no external DTD, no namespaces). */
export function validateXmlText(text) {
  const errors = [];
  const stack = [];
  const tagRe = /<\s*(\/?)\s*([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)(\/?)\s*>/g;
  const withoutComments = text.replace(/<!--[\s\S]*?-->/g, "").replace(/<\?[\s\S]*?\?>/g, "");
  let match;
  let lastIndex = 0;
  while ((match = tagRe.exec(withoutComments))) {
    if (withoutComments.slice(lastIndex, match.index).includes("<")) {
      errors.push({ message: "Stray '<' in XML content" });
      break;
    }
    lastIndex = tagRe.lastIndex;
    const [, closing, name, attrs, selfClosing] = match;
    if (closing) {
      const open = stack.pop();
      if (open !== name) errors.push({ message: `Mismatched closing tag </${name}>, expected </${open ?? "none"}>` });
    } else if (!selfClosing) {
      stack.push(name);
    }
    const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*("[^"]*"|'[^']*')/g;
    let attrMatch;
    let attrCount = 0;
    while ((attrMatch = attrRe.exec(attrs ?? ""))) {
      attrCount += 1;
      if (!attrMatch[2]) errors.push({ message: `Unquoted attribute ${attrMatch[1]} in <${name}>` });
    }
    const leftover = (attrs ?? "").replace(attrRe, "").trim();
    if (leftover) errors.push({ message: `Malformed attributes in <${name}>: ${leftover.slice(0, 60)}` });
  }
  if (lastIndex < withoutComments.length && withoutComments.slice(lastIndex).includes("<")) {
    errors.push({ message: "Unparsed markup at end of XML" });
  }
  if (stack.length) errors.push({ message: `Unclosed tags: ${stack.join(", ")}` });
  return { ok: errors.length === 0, errors };
}

export async function validateXmlDir(dir) {
  const files = (await walk(dir, { ignore: [".git/**", "Libs/**", "libs/**"] })).filter((entry) =>
    entry.name.toLowerCase().endsWith(".xml"),
  );
  const errors = [];
  for (const entry of files) {
    const result = validateXmlText(await fs.readFile(entry.full, "utf8"));
    for (const error of result.errors) {
      errors.push({ code: "XML_INVALID", file: entry.rel, message: error.message });
    }
  }
  return { ok: errors.length === 0, errors, warnings: [], files: files.length };
}
