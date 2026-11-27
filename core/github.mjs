import { promises as fs } from "node:fs";
import path from "node:path";
import { fetchJson, redact, toPosix, walk } from "./util.mjs";

const API = "https://api.github.com";
const EXCLUDED = [".git", "node_modules", "dist", ".waf-cache", ".luacheckcache"];

function tokenFrom(options = {}) {
  return options.token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? null;
}

export async function githubApi(pathname, options = {}) {
  const token = tokenFrom(options);
  if (!token) return { ok: false, status: 0, error: "GITHUB_TOKEN is not set" };
  const url = pathname.startsWith("http") ? pathname : `${API}${pathname}`;
  try {
    const { data, response } = await fetchJson(url, {
      method: options.method ?? "GET",
      body: options.body ? JSON.stringify(options.body) : undefined,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(options.body ? { "content-type": "application/json" } : {}),
      },
    });
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    return { ok: false, status: error.status ?? 0, error: redact(error.message) };
  }
}

export async function getAuthenticatedUser(token) {
  const result = await githubApi("/user", { token });
  if (!result.ok) throw new Error(`GitHub auth failed (${result.status}): ${result.error ?? result.data?.message}`);
  return result.data;
}

export async function repoExists(owner, name, token) {
  if (!tokenFrom({ token })) return { exists: false, status: 0, data: null, unauthenticated: true };
  const result = await githubApi(`/repos/${owner}/${name}`, { token });
  return { exists: result.ok, status: result.status, data: result.data };
}

export async function createRepo(options) {
  const { owner, name, description = "", private: isPrivate = false, homepage = "", token } = options;
  const user = await getAuthenticatedUser(token);
  const isOrg = owner && owner.toLowerCase() !== user.login.toLowerCase();
  const pathname = isOrg ? `/orgs/${owner}/repos` : "/user/repos";
  const result = await githubApi(pathname, {
    method: "POST",
    token,
    body: {
      name,
      description,
      private: isPrivate,
      homepage,
      has_issues: true,
      has_wiki: false,
      has_projects: false,
      auto_init: false,
    },
  });
  if (result.ok) return { ok: true, created: true, repo: result.data, fullName: result.data.full_name };
  if (result.status === 422) {
    const check = await repoExists(owner, name, token);
    if (check.exists) return { ok: true, created: false, repo: check.data, fullName: check.data.full_name };
  }
  return { ok: false, created: false, status: result.status, error: result.error ?? result.data?.message };
}

function collectFiles(dir) {
  return walk(dir, { ignore: EXCLUDED }).then((files) =>
    files.filter((file) => !/\.(zip|waf-cache)$/i.test(file.name) && !file.rel.endsWith(".DS_Store")),
  );
}

async function createBlob(owner, name, file, token) {
  const bytes = await fs.readFile(file.full);
  const result = await githubApi(`/repos/${owner}/${name}/git/blobs`, {
    method: "POST",
    token,
    body: { content: bytes.toString("base64"), encoding: "base64" },
  });
  if (!result.ok) throw new Error(`blob ${file.rel}: ${result.error ?? result.data?.message}`);
  return { path: toPosix(file.rel), mode: "100644", type: "blob", sha: result.data.sha };
}

async function branchHead(owner, name, branch, token) {
  const result = await githubApi(`/repos/${owner}/${name}/git/ref/heads/${branch}`, { token });
  if (!result.ok) return null;
  return result.data.object.sha;
}

export async function getDefaultBranch(owner, name, token) {
  const repo = await githubApi(`/repos/${owner}/${name}`, { token });
  return repo.ok ? repo.data.default_branch : "main";
}

/**
 * Publish a working directory through the GitHub Git Data API (no local git required).
 * Creates blobs + tree + commit + branch ref in a few HTTPS calls, which keeps the
 * pipeline usable in sandboxes where child processes are blocked.
 */
export async function pushViaApi(dir, options = {}) {
  const { owner, name, token, branch = "main", message = "chore: initial addon scaffold" } = options;
  if (!tokenFrom({ token })) return { ok: false, error: "GITHUB_TOKEN is not set" };
  const files = await collectFiles(dir);
  if (!files.length) return { ok: false, error: `Nothing to publish in ${dir}` };
  const entries = [];
  for (let index = 0; index < files.length; index += 1) {
    entries.push(await createBlob(owner, name, files[index], token));
  }
  const parent = await branchHead(owner, name, branch, token);
  let baseTree = null;
  if (parent) {
    const commit = await githubApi(`/repos/${owner}/${name}/git/commits/${parent}`, { token });
    if (commit.ok) baseTree = commit.data.tree.sha;
  }
  const tree = await githubApi(`/repos/${owner}/${name}/git/trees`, {
    method: "POST",
    token,
    body: { tree: entries, ...(baseTree ? { base_tree: baseTree } : {}) },
  });
  if (!tree.ok) return { ok: false, stage: "tree", error: tree.error ?? tree.data?.message };
  const commit = await githubApi(`/repos/${owner}/${name}/git/commits`, {
    method: "POST",
    token,
    body: { message, tree: tree.data.sha, parents: parent ? [parent] : [] },
  });
  if (!commit.ok) return { ok: false, stage: "commit", error: commit.error ?? commit.data?.message };
  const ref = parent
    ? await githubApi(`/repos/${owner}/${name}/git/refs/heads/${branch}`, {
        method: "PATCH",
        token,
        body: { sha: commit.data.sha, force: false },
      })
    : await githubApi(`/repos/${owner}/${name}/git/refs`, {
        method: "POST",
        token,
        body: { ref: `refs/heads/${branch}`, sha: commit.data.sha },
      });
  if (!ref.ok) return { ok: false, stage: "ref", error: ref.error ?? ref.data?.message };
  return {
    ok: true,
    method: "api",
    repoUrl: `https://github.com/${owner}/${name}`,
    branch,
    commitSha: commit.data.sha,
    files: entries.length,
  };
}

export async function createTag(owner, name, tag, sha, token) {
  if (!tokenFrom({ token })) return { ok: false, error: "GITHUB_TOKEN is not set" };
  const result = await githubApi(`/repos/${owner}/${name}/git/refs`, {
    method: "POST",
    token,
    body: { ref: `refs/tags/${tag}`, sha },
  });
  if (result.ok) return { ok: true, tag, sha };
  if (result.status === 422) return { ok: true, tag, sha, existing: true };
  return { ok: false, tag, error: result.error ?? result.data?.message };
}

export async function publishRepo(dir, options = {}) {
  const { owner, name, description, private: isPrivate, dryRun = true } = options;
  const token = tokenFrom(options);
  const check = await repoExists(owner, name, token);
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      configured: Boolean(token),
      exists: check.exists,
      wouldCreate: Boolean(token) && !check.exists,
      repoUrl: `https://github.com/${owner}/${name}`,
      note: token
        ? check.exists
          ? "Repository exists; a live run would commit and push through the GitHub API"
          : "Repository would be created and pushed through the GitHub API"
        : "GITHUB_TOKEN is not set: repository state unknown",
    };
  }
  if (!token) return { ok: false, error: "GITHUB_TOKEN is required for a live GitHub deploy" };
  const created = check.exists ? { ok: true, created: false, fullName: `${owner}/${name}` } : await createRepo({ ...options, token });
  if (!created.ok) return { ok: false, stage: "create", error: created.error, status: created.status };
  const branch = (await getDefaultBranch(owner, name, token)) || "main";
  const push = await pushViaApi(dir, { owner, name, token, branch, message: "chore: initial addon scaffold" });
  return { ...push, created: created.created, repository: `${owner}/${name}` };
}

export async function createRelease(owner, name, options = {}) {
  const { tag, title = tag, body = "", token, draft = false, prerelease = false, dryRun = true } = options;
  if (dryRun) return { ok: true, dryRun: true, url: `https://github.com/${owner}/${name}/releases/tag/${tag}` };
  const result = await githubApi(`/repos/${owner}/${name}/releases`, {
    method: "POST",
    token,
    body: { tag_name: tag, name: title, body, draft, prerelease },
  });
  if (!result.ok) return { ok: false, status: result.status, error: result.error ?? result.data?.message };
  return { ok: true, url: result.data.html_url, id: result.data.id };
}

export async function latestRelease(owner, name, token) {
  const result = await githubApi(`/repos/${owner}/${name}/releases/latest`, { token });
  return result.ok ? result.data : null;
}

export async function verifyRepo(owner, name, token, options = {}) {
  const { branch = "main" } = options;
  if (!tokenFrom({ token })) {
    return { ok: false, reason: "GITHUB_TOKEN is not set; cannot verify the GitHub repository" };
  }
  const repo = await repoExists(owner, name, token);
  if (!repo.exists) return { ok: false, reason: `Repository ${owner}/${name} does not exist` };
  const branchCheck = await githubApi(`/repos/${owner}/${name}/branches/${branch}`, { token });
  const workflows = await githubApi(`/repos/${owner}/${name}/contents/.github/workflows?ref=${branch}`, { token });
  return {
    ok: branchCheck.ok,
    repoUrl: repo.data.html_url,
    defaultBranch: repo.data.default_branch,
    branchExists: branchCheck.ok,
    private: repo.data.private,
    workflows: Array.isArray(workflows.data) ? workflows.data.map((item) => item.name) : [],
    release: await latestRelease(owner, name, token),
  };
}
