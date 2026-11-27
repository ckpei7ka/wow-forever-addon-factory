import { promises as fs } from "node:fs";
import path from "node:path";
import { isSemver } from "./toc.mjs";
import { git, readJsonIfExists, writeJson } from "./util.mjs";

export { isSemver };

export function parseSemver(version) {
  const match = String(version ?? "").trim().match(
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/,
  );
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
    build: match[5] ?? null,
    raw: String(version).trim(),
  };
}

export function compareSemver(a, b) {
  const left = typeof a === "string" ? parseSemver(a) : a;
  const right = typeof b === "string" ? parseSemver(b) : b;
  if (!left || !right) throw new Error(`Cannot compare versions: ${a} vs ${b}`);
  for (const key of ["major", "minor", "patch"]) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (!left.prerelease.length && right.prerelease.length) return 1;
  if (left.prerelease.length && !right.prerelease.length) return -1;
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const l = left.prerelease[index];
    const r = right.prerelease[index];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const lnum = /^\d+$/.test(l);
    const rnum = /^\d+$/.test(r);
    if (lnum && rnum && Number(l) !== Number(r)) return Number(l) < Number(r) ? -1 : 1;
    if (lnum !== rnum) return lnum ? -1 : 1;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

export function bumpSemver(version, type = "patch") {
  const parsed = parseSemver(version);
  if (!parsed) throw new Error(`Not a semver version: ${version}`);
  if (["major", "minor", "patch", "prerelease"].includes(type)) {
    if (type === "major") return `${parsed.major + 1}.0.0`;
    if (type === "minor") return `${parsed.major}.${parsed.minor + 1}.0`;
    if (type === "patch") return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
    if (!parsed.prerelease.length) return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}-beta.1`;
    const last = parsed.prerelease.at(-1);
    const bumped = /^\d+$/.test(last)
      ? parsed.prerelease.slice(0, -1).concat(String(Number(last) + 1))
      : parsed.prerelease.concat("1");
    return `${parsed.major}.${parsed.minor}.${parsed.patch}-${bumped.join(".")}`;
  }
  if (/^\d+\.\d+\.\d+/.test(type) && parseSemver(type)) return type.trim();
  throw new Error(`Unknown bump type "${type}" (use major|minor|patch|prerelease or an explicit version)`);
}

export async function setVersionInTocs(dir, version) {
  if (!isSemver(version)) throw new Error(`Refusing to write non-semver version: ${version}`);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const changed = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".toc")) continue;
    const file = path.join(dir, entry.name);
    const text = await fs.readFile(file, "utf8");
    const updated = text.replace(/^(##\s*Version\s*:\s*).*$/gim, `$1${version}`);
    if (updated !== text) {
      await fs.writeFile(file, updated, "utf8");
      changed.push(entry.name);
    }
  }
  if (!changed.length) throw new Error(`No TOC with a ## Version directive in ${dir}`);
  return { changed, version };
}

export async function readPackageJsonVersion(dir) {
  const file = path.join(dir, "package.json");
  const data = await readJsonIfExists(file);
  return data?.version ?? null;
}

export async function setPackageJsonVersion(dir, version) {
  const file = path.join(dir, "package.json");
  const data = await readJsonIfExists(file);
  if (!data) return null;
  data.version = version;
  await writeJson(file, data);
  return file;
}

export async function generateChangelogFromGit(dir, options = {}) {
  const { since, maxCommits = 200 } = options;
  const range = since ? `${since}..HEAD` : "HEAD";
  const result = await git(["log", range, `--max-count=${maxCommits}`, "--pretty=format:%h%x09%s"], {
    cwd: dir,
    allowFailure: true,
  });
  if (!result.ok) return { ok: false, commits: [], text: "" };
  const commits = result.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash, ...rest] = line.split("\t");
      return { hash, subject: rest.join("\t") };
    });
  const groups = { added: [], changed: [], fixed: [], other: [] };
  for (const commit of commits) {
    const subject = commit.subject;
    const entry = `- ${subject} (${commit.hash})`;
    if (/^feat(\(|:)|^add(ed)?\b/i.test(subject)) groups.added.push(entry);
    else if (/^fix(\(|:)|^bugfix/i.test(subject)) groups.fixed.push(entry);
    else if (/^chore|^docs|^refactor|^perf|^test/i.test(subject)) groups.changed.push(entry);
    else groups.other.push(entry);
  }
  const sections = [
    ["Added", groups.added],
    ["Changed", groups.changed],
    ["Fixed", groups.fixed],
    ["Other", groups.other],
  ].filter(([, items]) => items.length);
  const text = sections.map(([title, items]) => `### ${title}\n\n${items.join("\n")}`).join("\n\n");
  return { ok: true, commits, count: commits.length, text };
}

export async function prependChangelog(dir, version, notes) {
  const file = path.join(dir, "CHANGELOG.md");
  const date = new Date().toISOString().slice(0, 10);
  const heading = `## [${version}] - ${date}`;
  let existing = "";
  try {
    existing = await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const body = notes?.trim() || "- No notable changes.";
  if (existing.includes(heading)) {
    return { file, changed: false, reason: "version already present" };
  }
  const marker = existing.match(/^#\s+Changelog.*$/m);
  const header = existing.startsWith("#") ? "" : "# Changelog\n\n";
  const next = existing.startsWith("#")
    ? existing.replace(/(^#\s+Changelog[^\n]*\n+)/m, `$1${heading}\n\n${body}\n\n`)
    : `${header}${heading}\n\n${body}\n\n${existing}`;
  await fs.writeFile(file, next, "utf8");
  return { file, changed: true, marker: Boolean(marker) };
}

export async function latestTag(dir) {
  const result = await git(["describe", "--tags", "--abbrev=0"], { cwd: dir, allowFailure: true });
  return result.ok ? result.stdout.trim() : null;
}
