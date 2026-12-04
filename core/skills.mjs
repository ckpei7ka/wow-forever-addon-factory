import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT, exists, walk, writeJson } from "./util.mjs";

/**
 * Skills are shipped source and installed copies. The factory owns both:
 * `waf skills install` copies a skill tree, `waf skills check` proves the copy
 * is byte-identical to the source, and `waf doctor`/CI fail on drift. Without
 * this, `~/.dsh/skills` silently rots (the 2026-11 audit found two drifted
 * skills and one missing skill out of seven).
 */

export const SKILLS_SOURCE = path.join(ROOT, "skills");
export const SKILLS_MANIFEST = ".waf-skills.json";
const MANAGED_PREFIXES = ["wow-forever-"];

export function dshSkillsDir(env = process.env) {
  const home = env.DSH_HOME ? path.resolve(env.DSH_HOME) : path.join(os.homedir(), ".dsh");
  return path.join(home, "skills");
}

export function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return { data: {}, body: text };
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!field) continue;
    let value = field[2].trim();
    if (/^".*"$/.test(value) || /^'.*'$/.test(value)) value = value.slice(1, -1);
    data[field[1]] = value;
  }
  return { data, body: text.slice(match[0].length).trim() };
}

/**
 * Content digest of a skill directory: relative path + file bytes for every
 * file, in a stable order. Byte-exact, so a reformatted SKILL.md is drift.
 */
export async function digestDir(dir) {
  const files = (await walk(dir)).sort((a, b) => a.rel.localeCompare(b.rel));
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(`${file.rel}\0`);
    hash.update(await fs.readFile(file.full));
    hash.update("\0");
  }
  return { sha256: hash.digest("hex"), files: files.length };
}

export async function listSkills(root = SKILLS_SOURCE) {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const skills = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const skillFile = path.join(dir, "SKILL.md");
    if (!(await exists(skillFile))) continue;
    const text = await fs.readFile(skillFile, "utf8");
    const { data, body } = parseFrontmatter(text);
    const digest = await digestDir(dir);
    skills.push({
      name: entry.name,
      declaredName: data.name ?? null,
      description: data.description ?? "",
      dir,
      descriptionLength: String(data.description ?? "").length,
      bodyLength: body.length,
      ...digest,
    });
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Static problems that make a skill unusable by an agent host: missing
 * frontmatter, a declared name that differs from the directory, a description
 * that cannot be used for routing, or no body to follow.
 */
export async function validateSkills(root = SKILLS_SOURCE) {
  const skills = await listSkills(root);
  const problems = [];
  if (!skills.length) problems.push({ skill: null, problem: `no skills found in ${root}` });
  for (const skill of skills) {
    if (!skill.declaredName) problems.push({ skill: skill.name, problem: "frontmatter is missing `name`" });
    else if (skill.declaredName !== skill.name) {
      problems.push({ skill: skill.name, problem: `frontmatter name "${skill.declaredName}" does not match the directory` });
    }
    if (!skill.description) problems.push({ skill: skill.name, problem: "frontmatter is missing `description`" });
    else if (skill.descriptionLength < 80) {
      problems.push({ skill: skill.name, problem: `description is too short to route on (${skill.descriptionLength} chars)` });
    }
    if (skill.descriptionLength > 1024) {
      problems.push({ skill: skill.name, problem: `description exceeds 1024 chars (${skill.descriptionLength})` });
    }
    if (!skill.bodyLength) problems.push({ skill: skill.name, problem: "SKILL.md has no body" });
  }
  return { skills, problems, ok: problems.length === 0 };
}

export async function readManifest(dest = dshSkillsDir()) {
  try {
    return JSON.parse(await fs.readFile(path.join(dest, SKILLS_MANIFEST), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export async function checkSkills({ source = SKILLS_SOURCE, dest = dshSkillsDir() } = {}) {
  const skills = await listSkills(source);
  const manifest = await readManifest(dest);
  const missing = [];
  const drifted = [];
  const ok = [];
  for (const skill of skills) {
    const installed = path.join(dest, skill.name);
    if (!(await exists(path.join(installed, "SKILL.md")))) {
      missing.push(skill.name);
      continue;
    }
    const current = await digestDir(installed);
    if (current.sha256 !== skill.sha256) {
      drifted.push({
        name: skill.name,
        expected: skill.sha256,
        actual: current.sha256,
        files: current.files,
        expectedFiles: skill.files,
      });
    } else {
      ok.push(skill.name);
    }
  }
  return {
    ok: missing.length === 0 && drifted.length === 0,
    source,
    dest,
    installed: ok,
    missing,
    drifted,
    manifest: manifest
      ? { version: manifest.version ?? null, installedAt: manifest.installedAt ?? null, skills: Object.keys(manifest.skills ?? {}).length }
      : null,
    managed: skills.map((skill) => skill.name).filter((name) => MANAGED_PREFIXES.some((prefix) => name.startsWith(prefix))),
  };
}

export async function installSkills({ source = SKILLS_SOURCE, dest = dshSkillsDir(), force = false } = {}) {
  const skills = await listSkills(source);
  await fs.mkdir(dest, { recursive: true });
  const installed = [];
  const updated = [];
  const skipped = [];
  const unchanged = [];
  for (const skill of skills) {
    const target = path.join(dest, skill.name);
    const already = await exists(path.join(target, "SKILL.md"));
    if (!already) {
      await fs.cp(skill.dir, target, { recursive: true });
      installed.push(skill.name);
      continue;
    }
    const current = await digestDir(target);
    if (current.sha256 === skill.sha256) {
      unchanged.push(skill.name);
      continue;
    }
    if (!force) {
      skipped.push({ name: skill.name, reason: "installed copy differs from source; rerun with --force" });
      continue;
    }
    await fs.rm(target, { recursive: true, force: true });
    await fs.cp(skill.dir, target, { recursive: true });
    updated.push(skill.name);
  }
  const now = new Date().toISOString();
  const manifest = {
    generator: "waf skills install",
    version: (await readPackageVersion()),
    installedAt: now,
    source,
    skills: Object.fromEntries(skills.map((skill) => [skill.name, { sha256: skill.sha256, files: skill.files }])),
  };
  await writeJson(path.join(dest, SKILLS_MANIFEST), manifest);
  return { ok: skipped.length === 0, dest, installed, updated, unchanged, skipped, manifest };
}

async function readPackageVersion() {
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8"));
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}
