import { promises as fs } from "node:fs";
import path from "node:path";
import { TEMPLATES_DIR, exists, git, run, walk } from "./util.mjs";
import { parseAddonDir } from "./toc.mjs";
import { lintLuaDir, validateXmlDir } from "./lua.mjs";

const TEMPLATE_DIR = path.join(TEMPLATES_DIR, "addon");

export function scaffoldValues(input = {}) {
  const name = String(input.name ?? "MyAddon").replace(/[^A-Za-z0-9_]/g, "");
  const title = input.title ?? input.name ?? name;
  const author = input.author ?? "YourName";
  const version = input.version ?? "0.1.0";
  const prefix = input.prefix ?? name.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const curseProjectId = input.curseProjectId ? String(input.curseProjectId) : "";
  const wagoId = input.wagoId ? String(input.wagoId) : "";
  const githubOwner = input.githubOwner ?? "YOUR_GITHUB_NAME";
  const repoUrl = input.repoUrl ?? `https://github.com/${githubOwner}/${name}`;
  return {
    ADDON_NAME: name,
    ADDON_TITLE: title,
    DESCRIPTION: input.description ?? `${title} for World of Warcraft: Forever.`,
    AUTHOR: author,
    VERSION: version,
    PREFIX: prefix,
    YEAR: String(new Date().getFullYear()),
    GITHUB_OWNER: githubOwner,
    GITHUB_REPO_URL: repoUrl,
    CURSEFORGE_PROJECT_ID: curseProjectId,
    WAGO_ID: wagoId,
    CURSEFORGE_LINE: curseProjectId ? `## X-Curse-Project-ID: ${curseProjectId}` : "",
    WAGO_LINE: wagoId ? `## X-Wago-ID: ${wagoId}` : "",
    CURSEFORGE_ARG: curseProjectId ? `-p ${curseProjectId}` : "",
    WAGO_ARG: wagoId ? `-a ${wagoId}` : "",
  };
}

export function applyTemplate(text, values) {
  let output = String(text);
  for (const [key, value] of Object.entries(values)) {
    output = output.replaceAll(`{{${key}}}`, String(value));
    output = output.replaceAll(`__${key}__`, String(value));
  }
  // Remove lines that became empty because an optional metadata line was not set.
  output = output.replace(/^[ \t]*\n(?=## Interface)/gm, "");
  return output;
}

export async function scaffoldAddon(input = {}) {
  const values = scaffoldValues(input);
  const targetDir = path.resolve(input.dir ?? path.join("addons", values.ADDON_NAME));
  const force = Boolean(input.force);
  const existing = await exists(targetDir);
  if (existing) {
    const entries = await fs.readdir(targetDir).catch(() => []);
    if (entries.length && !force) {
      throw new Error(`Target directory is not empty: ${targetDir} (pass force:true to overwrite)`);
    }
  }
  const files = await walk(TEMPLATE_DIR);
  if (!files.length) throw new Error(`Addon template is empty: ${TEMPLATE_DIR}`);
  const written = [];
  for (const file of files) {
    const rel = applyTemplate(file.rel, values);
    const dest = path.join(targetDir, rel);
    if ((await exists(dest)) && !force) continue;
    await fs.mkdir(path.dirname(dest), { recursive: true });
    const content = applyTemplate(await fs.readFile(file.full, "utf8"), values);
    await fs.writeFile(dest, content, "utf8");
    written.push(rel);
  }

  const validation = await parseAddonDir(targetDir, { profile: "forever" });
  const lua = await lintLuaDir(targetDir);
  const xml = await validateXmlDir(targetDir);

  let gitInit = null;
  if (input.gitInit) {
    const init = await run("git", ["init", "-b", input.branch ?? "main"], { cwd: targetDir, allowFailure: true });
    if (init.ok) {
      await git(["add", "-A"], { cwd: targetDir, allowFailure: true });
      const commit = await git(
        ["-c", "user.name=wow-addon-factory", "-c", "user.email=factory@users.noreply.github.com", "commit", "-m", "chore: scaffold addon"],
        { cwd: targetDir, allowFailure: true },
      );
      gitInit = { ok: commit.ok, stderr: commit.stderr };
    } else {
      gitInit = { ok: false, stderr: init.stderr };
    }
  }

  return {
    ok: validation.ok && lua.ok && xml.ok,
    dir: targetDir,
    name: values.ADDON_NAME,
    title: values.ADDON_TITLE,
    version: values.VERSION,
    files: written,
    validation,
    lua,
    xml,
    gitInit,
  };
}
