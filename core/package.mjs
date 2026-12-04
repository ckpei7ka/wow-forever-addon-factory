import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { zipSync } from "fflate";
import YAML from "yaml";
import { ensureDir, matchesGlob, walk } from "./util.mjs";

const DEFAULT_IGNORE = [
  ".git/**",
  ".github/**",
  "**/*.zip",
  "**/.DS_Store",
  "**/Thumbs.db",
  "**/.luacheckcache",
  "**/audit.sarif",
  "**/node_modules/**",
  "**/*.pdb",
  "**/*.log",
];

// Constructed in local time on purpose: fflate writes the DOS date/time from
// the Date's LOCAL fields, so this instant yields 1980-01-01 00:00 in every
// timezone and the zip bytes stay identical across machines.
const FIXED_MTIME = new Date(1980, 0, 1, 0, 0, 0);

export async function readPkgmeta(dir) {
  const file = path.join(dir, ".pkgmeta");
  try {
    const text = await fs.readFile(file, "utf8");
    return { data: YAML.parse(text) ?? {}, file };
  } catch (error) {
    if (error.code === "ENOENT") return { data: {}, file: null };
    throw new Error(`Invalid .pkgmeta: ${error.message}`);
  }
}

export function resolvePackageAs(meta, fallback) {
  return meta["package-as"] || fallback;
}

export async function collectPackageFiles(dir, options = {}) {
  const { meta = {}, packageAs } = options;
  const ignore = [...DEFAULT_IGNORE, ...(meta.ignore ?? [])];
  const moveFolders = meta["move-folders"] ?? {};
  const files = await walk(dir, { ignore });
  const entries = [];
  for (const entry of files) {
    if (entry.rel === ".pkgmeta" || entry.rel === ".gitignore" || entry.rel === ".luacheckrc") continue;
    let target = entry.rel;
    for (const [from, to] of Object.entries(moveFolders)) {
      if (target === from || target.startsWith(`${from}/`)) {
        target = `${to}${target.slice(from.length)}`;
        break;
      }
    }
    entries.push({ ...entry, target: `${packageAs}/${target}` });
  }
  return entries;
}

export async function packageAddon(dir, options = {}) {
  const { outDir = path.join(path.dirname(dir), "dist"), version, packageAs, keepDir = false } = options;
  const cwd = path.resolve(dir);
  const { data: meta } = await readPkgmeta(cwd);
  const folderName = packageAs || resolvePackageAs(meta, path.basename(cwd));
  const entries = (await collectPackageFiles(cwd, { meta, packageAs: folderName })).sort((a, b) =>
    a.target < b.target ? -1 : a.target > b.target ? 1 : 0,
  );
  if (!entries.length) throw new Error(`No files to package in ${cwd}`);
  const toc = entries.find((entry) => /\.toc$/i.test(entry.target) && !/_camelot\.toc$/i.test(entry.target));
  if (!toc) throw new Error(`Refusing to package ${cwd}: no main .toc file found`);

  const zipData = {};
  for (const entry of entries) {
    zipData[entry.target] = [new Uint8Array(await fs.readFile(entry.full)), { mtime: FIXED_MTIME }];
  }
  const zipped = zipSync(zipData, { level: 9 });
  const safeVersion = (version || "dev").replace(/[^A-Za-z0-9._-]/g, "-");
  const zipName = `${folderName}-${safeVersion}.zip`;
  await ensureDir(outDir);
  const zipPath = path.join(outDir, zipName);
  await fs.writeFile(zipPath, zipped);
  const sha256 = createHash("sha256").update(zipped).digest("hex");
  return {
    ok: true,
    zipPath,
    zipName,
    sha256,
    size: zipped.length,
    folderName,
    version: version ?? null,
    files: entries.map((entry) => entry.target),
    keepDir,
  };
}

export function packageEntriesForManifest(result) {
  return {
    file: result.zipName,
    sha256: result.sha256,
    size: result.size,
    folder: result.folderName,
    version: result.version,
    files: result.files.length,
  };
}
