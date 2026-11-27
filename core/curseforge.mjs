import { promises as fs } from "node:fs";
import path from "node:path";
import { fetchJson, fetchText, redact } from "./util.mjs";
import { FOREVER } from "./forever.mjs";

const DEFAULT_BASE = "https://wow.curseforge.com";
export const FOREVER_GAME_VERSION_TYPE_ID = 88568;

function tokenFrom(options = {}) {
  const token = options.token ?? process.env.CF_API_TOKEN ?? process.env.CURSEFORGE_API_KEY;
  if (!token) throw new Error("CF_API_TOKEN is required for CurseForge uploads");
  return token;
}

export async function resolveForeverGameVersion(options = {}) {
  const token = tokenFrom(options);
  const base = options.baseUrl ?? DEFAULT_BASE;
  const { data } = await fetchJson(`${base}/api/game/versions`, {
    headers: { "X-Api-Token": token, accept: "application/json" },
  });
  const list = Array.isArray(data) ? data : data?.data ?? [];
  const matches = list.filter(
    (item) =>
      Number(item.gameVersionTypeID ?? item.gameVersionTypeId) === FOREVER_GAME_VERSION_TYPE_ID &&
      String(item.name) === FOREVER.curseforgeGameVersion,
  );
  if (!matches.length) {
    throw new Error(`CurseForge game version ${FOREVER.curseforgeGameVersion} (type ${FOREVER_GAME_VERSION_TYPE_ID}) not found; got ${list.length} versions`);
  }
  return { id: matches[0].id, name: matches[0].name, gameVersionTypeId: FOREVER_GAME_VERSION_TYPE_ID, all: matches };
}

export async function uploadFile(options) {
  const {
    projectId,
    zipPath,
    changelog = "",
    changelogType = "markdown",
    displayName,
    releaseType = "release",
    gameVersionId,
    gameVersionName = FOREVER.curseforgeGameVersion,
    token,
    baseUrl = DEFAULT_BASE,
  } = options;
  if (!projectId) throw new Error("CurseForge project id is required (## X-Curse-Project-ID or --project)");
  if (!zipPath) throw new Error("zipPath is required");
  const apiToken = tokenFrom({ token });
  const resolvedVersion = gameVersionId ? { id: gameVersionId, name: gameVersionName } : await resolveForeverGameVersion({ token: apiToken, baseUrl });
  const buffer = await fs.readFile(zipPath);
  const metadata = {
    changelog,
    changelogType,
    displayName: displayName ?? path.basename(zipPath),
    releaseType,
    gameVersions: [resolvedVersion.id],
    gameVersionNames: [resolvedVersion.name],
    isMarkedForManualRelease: false,
  };
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }), "metadata.json");
  form.append("file", new Blob([buffer], { type: "application/zip" }), path.basename(zipPath));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180_000);
  try {
    const response = await fetch(`${baseUrl}/api/projects/${projectId}/upload-file`, {
      method: "POST",
      headers: { "X-Api-Token": apiToken },
      body: form,
      signal: controller.signal,
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }
    if (!response.ok) {
      return { ok: false, status: response.status, error: redact(text).slice(0, 1000), metadata, body };
    }
    return {
      ok: true,
      status: response.status,
      fileId: body.id ?? body.fileID ?? null,
      projectId,
      projectUrl: `https://www.curseforge.com/wow/addons/project/${projectId}`,
      metadata,
      body,
    };
  } catch (error) {
    return { ok: false, error: redact(error.message), metadata };
  } finally {
    clearTimeout(timer);
  }
}

export async function uploadDryRun(options) {
  const { token = process.env.CF_API_TOKEN ?? process.env.CURSEFORGE_API_KEY, projectId } = options;
  const checks = {
    token: Boolean(token),
    projectId: Boolean(projectId),
    zip: Boolean(options.zipPath),
    version: null,
  };
  if (token) {
    try {
      checks.version = await resolveForeverGameVersion({ token });
    } catch (error) {
      checks.version = { error: error.message };
    }
  }
  const blockers = [];
  if (!checks.token) blockers.push("CF_API_TOKEN is not set (required for the live upload)");
  if (!checks.projectId) blockers.push("CurseForge project id is missing");
  if (!checks.zip) blockers.push("release zip is missing");
  if (checks.version?.error) blockers.push(`Forever game version lookup failed: ${checks.version.error}`);
  const ok = checks.projectId && checks.zip && (!checks.token || (checks.version && !checks.version.error));
  return {
    ok,
    ready: ok && checks.token,
    dryRun: true,
    checks,
    blockers,
    projectUrl: projectId ? `https://www.curseforge.com/wow/addons/project/${projectId}` : null,
  };
}

export async function updateFile(options) {
  const { projectId, fileId, changelog, displayName, releaseType, token, baseUrl = DEFAULT_BASE } = options;
  const apiToken = tokenFrom({ token });
  const form = new FormData();
  const metadata = {
    changelog,
    displayName,
    releaseType,
    fileID: fileId,
    gameVersions: [FOREVER_GAME_VERSION_TYPE_ID],
  };
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }), "metadata.json");
  const response = await fetch(`${baseUrl}/api/projects/${projectId}/update-file`, {
    method: "POST",
    headers: { "X-Api-Token": apiToken },
    body: form,
  });
  const text = await response.text();
  return { ok: response.ok, status: response.status, body: text.slice(0, 1000) };
}

export async function checkProject(projectId, options = {}) {
  const token = options.token ?? process.env.CF_API_TOKEN ?? process.env.CURSEFORGE_API_KEY;
  if (!token) return { ok: false, error: "CF_API_TOKEN not set" };
  try {
    const { text } = await fetchText(`https://www.curseforge.com/wow/addons/project/${projectId}`, {
      headers: { "X-Api-Token": token },
    });
    return { ok: true, projectUrl: `https://www.curseforge.com/wow/addons/project/${projectId}`, bytes: text.length };
  } catch (error) {
    return { ok: false, error: redact(error.message) };
  }
}
