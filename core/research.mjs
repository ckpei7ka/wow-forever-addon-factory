import { slugify } from "./util.mjs";
import { fetchJson, fetchText, nowIso } from "./util.mjs";
import { foreverSupportFromText } from "./forever.mjs";

const CURSEFORGE_API = "https://api.curseforge.com/v1";
const GITHUB_API = "https://api.github.com";

function stripTags(value) {
  return String(value)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function keywordScore(query, text) {
  const tokens = String(query)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2);
  if (!tokens.length) return 0;
  const haystack = String(text).toLowerCase();
  const hits = tokens.filter((token) => haystack.includes(token)).length;
  return hits / tokens.length;
}

export async function searchCurseForge(query, options = {}) {
  const { apiKey = process.env.CURSEFORGE_API_KEY, pageSize = 20 } = options;
  if (!apiKey) {
    return { source: "curseforge", ok: false, blocked: "CURSEFORGE_API_KEY is not set", candidates: [] };
  }
  const url = `${CURSEFORGE_API}/mods/search?gameId=1&searchFilter=${encodeURIComponent(query)}&pageSize=${pageSize}&sortField=2&sortOrder=desc`;
  try {
    const { data } = await fetchJson(url, { headers: { "x-api-key": apiKey } });
    const candidates = (data?.data ?? []).map((mod) => {
      const versions = (mod.latestFilesIndexes ?? []).map((item) => item.gameVersion).filter(Boolean);
      const summary = `${mod.name} ${mod.summary ?? ""} ${versions.join(" ")}`;
      return normalizeCandidate({
        name: mod.name,
        slug: mod.slug,
        url: mod.links?.websiteUrl ?? `https://www.curseforge.com/wow/addons/${mod.slug}`,
        summary: mod.summary ?? "",
        source: "curseforge",
        downloads: mod.downloadCount ?? 0,
        updatedAt: mod.dateModified ?? null,
        supportsForever: versions.includes("1.60.1") || foreverSupportFromText(summary),
        evidence: versions.includes("1.60.1") ? "CurseForge file index includes game version 1.60.1" : "",
        tags: versions,
      });
    });
    return { source: "curseforge", ok: true, candidates, total: data?.pagination?.totalCount ?? candidates.length };
  } catch (error) {
    return { source: "curseforge", ok: false, blocked: error.message, candidates: [] };
  }
}

export async function searchGitHub(query, options = {}) {
  const { token = process.env.GITHUB_TOKEN, perPage = 20 } = options;
  const q = encodeURIComponent(`${query} (wow OR warcraft) addon`);
  const url = `${GITHUB_API}/search/repositories?q=${q}&sort=stars&order=desc&per_page=${perPage}`;
  try {
    const { data } = await fetchJson(url, {
      headers: {
        accept: "application/vnd.github+json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    const candidates = (data?.items ?? []).map((repo) =>
      normalizeCandidate({
        name: repo.name,
        slug: repo.name,
        url: repo.html_url,
        summary: repo.description ?? "",
        source: "github",
        downloads: repo.stargazers_count ?? 0,
        updatedAt: repo.pushed_at ?? null,
        supportsForever:
          foreverSupportFromText(`${repo.description ?? ""} ${(repo.topics ?? []).join(" ")}`) ||
          /forever|camelot/i.test(`${repo.name} ${repo.description ?? ""}`),
        evidence: "GitHub repository metadata",
        tags: repo.topics ?? [],
        license: repo.license?.spdx_id ?? null,
      }),
    );
    return { source: "github", ok: true, candidates, total: data?.total_count ?? candidates.length };
  } catch (error) {
    return { source: "github", ok: false, blocked: error.message, candidates: [] };
  }
}

export async function searchForeverDirectory(query, options = {}) {
  const { maxPages = 3, bestOnly = false } = options;
  const candidates = [];
  try {
    if (bestOnly || maxPages <= 1) {
      const { text } = await fetchText("https://wowforeveraddons.com/best");
      const blocks = [...text.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
      for (const block of blocks) {
        const link = block.match(/href="\/addons\/([a-z0-9-]+)"/i);
        if (!link) continue;
        const body = stripTags(block);
        candidates.push(
          normalizeCandidate({
            name: body.replace(/^\d+\s*/, "").split(/\b(?:Essential|Leveling|Dungeons|UI|PvP)\b/)[0].trim() || link[1],
            slug: link[1],
            url: `https://wowforeveraddons.com/addons/${link[1]}`,
            summary: body,
            source: "wowforeveraddons",
            supportsForever: /Forever version/i.test(body),
            evidence: "Curated Forever list marks a Forever version",
          }),
        );
      }
      return { source: "wowforeveraddons", ok: true, candidates, total: candidates.length };
    }

    for (let page = 1; page <= maxPages; page += 1) {
      const url = page === 1 ? "https://azeroth.wiki/forever/addons" : `https://azeroth.wiki/forever/addons/page/${page}`;
      const { text } = await fetchText(url);
      const links = [...text.matchAll(/href="\/forever\/addons\?addon=([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
      for (const link of links) {
        const name = stripTags(link[2]);
        if (!name) continue;
        candidates.push(
          normalizeCandidate({
            name,
            slug: link[1],
            url: `https://azeroth.wiki/forever/addons?addon=${link[1]}`,
            summary: "",
            source: "azeroth.wiki",
            supportsForever: true,
            evidence: "Listed in the Forever addon directory",
          }),
        );
      }
    }
    return { source: "azeroth.wiki", ok: true, candidates, total: candidates.length };
  } catch (error) {
    return { source: "wowforeveraddons", ok: false, blocked: error.message, candidates: [] };
  }
}

function normalizeCandidate(input) {
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim();
  return {
    key: slugify(name),
    name,
    slug: input.slug ?? slugify(name),
    url: input.url ?? "",
    summary: String(input.summary ?? "").slice(0, 800),
    source: input.source,
    downloads: input.downloads ?? 0,
    updatedAt: input.updatedAt ?? null,
    supportsForever: Boolean(input.supportsForever),
    foreverEvidence: input.evidence ?? "",
    tags: input.tags ?? [],
    license: input.license ?? null,
    score: 0,
    fit: null,
  };
}

export function mergeCandidates(groups) {
  const merged = new Map();
  for (const group of groups) {
    // Accept both search result groups ({candidates}) and a flat candidate array.
    for (const candidate of group.candidates ?? group ?? []) {
      const key = candidate.key ?? candidate.url ?? candidate.name;
      if (!key) continue;
      const source = candidate.source ?? "unknown";
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, { ...candidate, sources: [source] });
        continue;
      }
      existing.sources = [...new Set([...existing.sources, source])];
      existing.supportsForever = existing.supportsForever || candidate.supportsForever;
      existing.downloads = Math.max(existing.downloads, candidate.downloads);
      existing.score = Math.max(existing.score ?? 0, candidate.score ?? 0);
      if (!existing.summary && candidate.summary) existing.summary = candidate.summary;
      if (!existing.url && candidate.url) existing.url = candidate.url;
      if (candidate.foreverEvidence) existing.foreverEvidence ||= candidate.foreverEvidence;
    }
  }
  return [...merged.values()];
}

export async function researchExistingAddons(query, options = {}) {
  const { includeCurseForge = true, includeGitHub = true, includeDirectory = true, maxPages = 2 } = options;
  const startedAt = nowIso();
  const groups = [];
  if (includeCurseForge) groups.push(await searchCurseForge(query, options));
  if (includeGitHub) groups.push(await searchGitHub(query, options));
  if (includeDirectory) groups.push(await searchForeverDirectory(query, { maxPages }));

  const candidates = mergeCandidates(groups);
  for (const candidate of candidates) {
    const text = `${candidate.name} ${candidate.summary} ${(candidate.tags ?? []).join(" ")}`;
    candidate.keywordScore = Number(keywordScore(query, text).toFixed(2));
    candidate.foreverConfidence = candidate.supportsForever ? (candidate.foreverEvidence ? "high" : "medium") : "none";
    candidate.score = Number(
      (
        candidate.keywordScore * 50 +
        (candidate.supportsForever ? 25 : 0) +
        Math.min(20, Math.log10(Math.max(1, candidate.downloads)) * 5)
      ).toFixed(1),
    );
  }
  candidates.sort((a, b) => b.score - a.score);

  return {
    query,
    startedAt,
    finishedAt: nowIso(),
    sources: groups.map((group) => ({
      source: group.source,
      ok: group.ok,
      blocked: group.blocked ?? null,
      count: group.candidates?.length ?? 0,
    })),
    candidates,
    notes: groups.filter((group) => !group.ok).map((group) => `${group.source}: ${group.blocked}`),
  };
}
