import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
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

export async function writeJson(file, value) {
  await ensureDir(path.dirname(file));
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return file;
}

export async function writeText(file, value) {
  await ensureDir(path.dirname(file));
  await fs.writeFile(file, value, "utf8");
  return file;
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
