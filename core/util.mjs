import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const ROOT = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
export const RUNS_DIR = path.join(ROOT, "runs");
export const TEMPLATES_DIR = path.join(ROOT, "templates");
export const FIXTURES_DIR = path.join(ROOT, "test", "fixtures");

export function nowIso() {
  return new Date().toISOString();
}

export function slugify(value) {
  return String(value)
    .normalize("NFKD")
    .replace(/['’]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

export function safeName(value) {
  return String(value).replace(/[^A-Za-z0-9_ -]/g, "").trim();
}

// Search terms are compared across addon names, GitHub descriptions and prose
// requirements, so camelCase has to be split ("WritCratePrice" -> writ/crate/
// price) and plurals folded ("writs" -> "writ"). Generic WoW/addon words are
// dropped: they match everything and hide the subject of the addon.
const TOKEN_STOPWORDS = new Set([
  "wow",
  "world",
  "warcraft",
  "forever",
  "addon",
  "addons",
  "classic",
  "client",
  "version",
  "game",
  "tool",
  "tools",
  "helper",
  "simple",
  "plugin",
  "module",
  "that",
  "this",
  "with",
  "from",
  "your",
  "their",
  "will",
  "can",
  "all",
  "new",
  "need",
  "make",
  "based",
  "using",
  "into",
  "only",
  "also",
  "plus",
  "the",
  "and",
  "but",
  "not",
]);

export function stemToken(token) {
  const value = String(token).toLowerCase();
  if (value.length > 3 && value.endsWith("s") && !value.endsWith("ss") && !value.endsWith("us")) {
    return value.slice(0, -1);
  }
  return value;
}

export function tokenize(value) {
  const spaced = String(value ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase();
  const tokens = [];
  for (const raw of spaced.split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || TOKEN_STOPWORDS.has(raw)) continue;
    const token = stemToken(raw);
    if (!token || TOKEN_STOPWORDS.has(token) || tokens.includes(token)) continue;
    tokens.push(token);
  }
  return tokens;
}

export function loadEnv(file = path.join(ROOT, ".env")) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const loaded = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const [, name, rawValue] = match;
    // A real environment variable always wins over the file: CI and DSH pass
    // secrets through the environment, and a stale checkout must not shadow it.
    if (process.env[name] !== undefined) continue;
    let value = rawValue.trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "");
    }
    process.env[name] = value;
    loaded.push(name);
  }
  return loaded;
}

export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export async function readJson(file) {
  return JSON.parse(await fs.readFile(file, "utf8"));
}

export async function readJsonIfExists(file) {
  try {
    return await readJson(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// A crash between truncate and write would leave a half-written run.json. Write
// to a sibling temp file and rename it into place instead: readers either see
// the old complete file or the new complete file, never a torn one.
export async function writeFileAtomic(file, data) {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await fs.writeFile(tmp, data, typeof data === "string" ? "utf8" : undefined);
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(tmp, file);
        return file;
      } catch (error) {
        if (!["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= 4) throw error;
        await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
      }
    }
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

export async function writeJson(file, value) {
  return writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

export async function writeText(file, value) {
  return writeFileAtomic(file, value);
}

export async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

export async function walk(dir, options = {}) {
  const { ignore = [], root = dir } = options;
  const output = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return output;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).split(path.sep).join("/");
    if (ignore.some((pattern) => matchesGlob(rel, pattern))) continue;
    if (entry.isDirectory()) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      output.push(...(await walk(full, { ...options, root })));
    } else if (entry.isFile()) {
      output.push({ full, rel, name: entry.name });
    }
  }
  return output;
}

export function matchesGlob(rel, pattern) {
  if (!pattern) return false;
  if (pattern.endsWith("/**")) {
    return rel === pattern.slice(0, -3) || rel.startsWith(pattern.slice(0, -2));
  }
  if (pattern.startsWith("**/")) {
    const tail = pattern.slice(3);
    return rel === tail || rel.endsWith(`/${tail}`) || matchesGlob(rel, tail);
  }
  if (pattern.includes("*")) {
    const escaped = pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return new RegExp(`^${escaped}$`).test(rel);
  }
  return rel === pattern || rel.startsWith(`${pattern}/`);
}

export async function fetchText(url, options = {}) {
  const { timeoutMs = 25000, retries = 2, headers = {}, method = "GET", body } = options;
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method,
        body,
        signal: controller.signal,
        headers: {
          "user-agent": "wow-addon-factory/0.1 (+https://github.com/)",
          accept: "application/json, text/plain, */*",
          ...headers,
        },
      });
      const text = await response.text();
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status} for ${url}: ${text.slice(0, 300)}`);
        error.status = response.status;
        error.body = text;
        if (response.status === 404) throw error;
        throw error;
      }
      return { text, response };
    } catch (error) {
      lastError = error;
      if (error.status === 404 || error.status === 401 || error.status === 403) break;
      if (attempt < retries) await sleep(500 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

export async function fetchJson(url, options = {}) {
  const { text, response } = await fetchText(url, {
    ...options,
    headers: { accept: "application/json", ...options.headers },
  });
  if (!text) return { data: null, response };
  try {
    return { data: JSON.parse(text), response };
  } catch (error) {
    error.message = `Invalid JSON from ${url}: ${error.message}`;
    throw error;
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function run(command, args = [], options = {}) {
  const { cwd = ROOT, timeoutMs = 120000, env = {}, allowFailure = false } = options;
  try {
    const result = await execFileAsync(command, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, ...env },
      windowsHide: true,
    });
    return { ok: true, code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const result = {
      ok: false,
      code: typeof error.code === "number" ? error.code : 1,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? error.message ?? String(error),
    };
    if (allowFailure) return result;
    const wrapped = new Error(`${command} ${args.join(" ")} failed: ${result.stderr.slice(0, 500)}`);
    wrapped.result = result;
    throw wrapped;
  }
}

export function redact(value) {
  if (value == null) return value;
  return String(value)
    .replace(/([?&](?:token|key|api_key|apikey)=)[^&\s]+/gi, "$1***")
    .replace(/(x-api-token:\s*)[^\s]+/gi, "$1***")
    .replace(/(https:\/\/)[^@\s]+@github\.com/gi, "$1***@github.com")
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, "***")
    .replace(/\b(CF_API_TOKEN|GITHUB_TOKEN|WAGO_API_TOKEN)=([^\s]+)/g, "$1=***");
}

export function env(name, fallback = "") {
  return process.env[name] ?? fallback;
}

export async function git(args, options = {}) {
  return run("git", args, { ...options, allowFailure: options.allowFailure ?? false });
}

export async function isGitRepo(dir) {
  if (!(await exists(path.join(dir, ".git")))) return false;
  const result = await run("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd: dir,
    allowFailure: true,
  });
  return result.ok && result.stdout.trim() === "true";
}

export function toPosix(value) {
  return String(value).split(path.sep).join("/");
}

export function relativeToRoot(value) {
  return toPosix(path.relative(ROOT, value));
}
