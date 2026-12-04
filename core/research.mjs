import path from "node:path";
import { FOREVER, foreverSupportFromText } from "./forever.mjs";
import {
  ROOT,
  fetchJson,
  fetchText,
  nowIso,
  readJsonIfExists,
  slugify,
  tokenize,
  writeJson,
} from "./util.mjs";

const CURSEFORGE_API = "https://api.curseforge.com/v1";
const GITHUB_API = "https://api.github.com";
const DIRECTORY_CACHE = path.join(ROOT, ".tmp", "wowforever-directory.json");
const DIRECTORY_TTL_MS = 7 * 86_400_000;
const RISK_ORDER = { high: 0, medium: 1, low: 2 };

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

function uniquePush(list, value) {
  if (!list.includes(value)) list.push(value);
}

function average(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

/**
 * Turn an addon idea into a handful of SHORT search queries and the terms used
 * to judge relevance. A single long sentence ("name + all must-have prose")
 * matches nothing on GitHub/CurseForge, which is how the WritCrateProfit run
 * missed nine existing addons.
 */
export function buildResearchQueries(requirement = {}) {
  const spec = typeof requirement === "string" ? { name: requirement } : requirement ?? {};
  const name = String(spec.name ?? "").trim();
  const nameTerms = tokenize(name);
  const weighted = new Map();
  const add = (term, weight) => weighted.set(term, (weighted.get(term) ?? 0) + weight);

  for (const term of nameTerms) add(term, 5);
  for (const feature of spec.mustHave ?? []) for (const term of tokenize(feature)) add(term, 3);
  for (const feature of spec.niceToHave ?? []) for (const term of tokenize(feature)) add(term, 1);
  for (const term of tokenize(spec.description ?? "")) add(term, 1);

  const terms = [...weighted.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([term]) => term);

  const queries = [];
  const seen = new Set();
  const push = (value) => {
    const query = String(value ?? "").replace(/\s+/g, " ").trim();
    if (!query || query.length < 3) return;
    const key = query.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    queries.push(query);
  };

  // 1) The whole subject first: GitHub ANDs the words, so "writ crate profit"
  // finds an addon that mentions all three, while a sentence finds nothing.
  if (nameTerms.length) push(nameTerms.join(" "));
  // 2) The rarest-looking subject word alone: "writ" reaches WritPath/WritPrice.
  if (nameTerms[0]) push(nameTerms[0]);
  // 3) Two subject words together: "writ crate".
  if (nameTerms.length > 1) push(`${nameTerms[0]} ${nameTerms[1]}`);
  // 4) The subject word plus the strongest domain word from the must-haves.
  const domain = terms.find((term) => !nameTerms.includes(term));
  if (nameTerms[0] && domain) push(`${nameTerms[0]} ${domain}`);
  // 5) The original camelCase token: publishers often keep it in the repo name.
  if (name && /\s/.test(name) === false && nameTerms.length > 1) push(name);

  return { queries: queries.slice(0, 5), terms: terms.slice(0, 12), nameTerms };
}

function phraseTokenCoverage(phrase, tokenSet) {
  const words = tokenize(phrase);
  if (!words.length) return 0;
  return words.filter((word) => tokenSet.has(word)).length / words.length;
}

function candidateTokenSet(candidate) {
  return new Set(
    tokenize(`${candidate.name ?? ""} ${candidate.summary ?? ""} ${(candidate.tags ?? []).join(" ")}`),
  );
}

/**
 * Judge how likely a candidate is the same addon/idea. This is deliberately
 * name-first: prose must-haves ("a movable window opened by a slash command")
 * describe UI, not the domain, so they cannot decide duplication on their own.
 */
export function assessDuplicateRisk(candidates, requirementInput) {
  const requirement = typeof requirementInput === "string" ? { name: requirementInput } : requirementInput ?? {};
  const { terms, nameTerms } = buildResearchQueries(requirement);
  const mustHave = (requirement.mustHave ?? []).map(String);
  const domainPool = terms.slice(0, 10);
  const domainDenominator = Math.min(6, domainPool.length);

  const evaluated = (candidates ?? []).map((candidate) => {
    const nameTokens = new Set(tokenize(candidate.name ?? ""));
    const textTokens = candidateTokenSet(candidate);
    const nameHits = nameTerms.filter((term) => nameTokens.has(term));
    const domainHits = domainPool.filter((term) => textTokens.has(term));
    const nameScore = nameTerms.length ? nameHits.length / nameTerms.length : 0;
    const domainScore = domainDenominator ? Math.min(1, domainHits.length / domainDenominator) : 0;
    const mustScore = mustHave.length
      ? average(mustHave.map((feature) => phraseTokenCoverage(feature, textTokens)))
      : 0;
    const supportsForever = Boolean(candidate.supportsForever);
    const exactName = nameTerms.length > 0 && nameHits.length === nameTerms.length;

    let risk = "low";
    const reasons = [];
    if (exactName) {
      risk = "high";
      reasons.push("name matches the requirement");
    } else if (supportsForever && nameScore >= 0.5 && (domainScore >= 0.3 || mustScore >= 0.2)) {
      risk = "high";
      reasons.push(`shares ${Math.round(nameScore * 100)}% of the subject words and is a Forever addon`);
    } else if (supportsForever && nameHits.length >= 1 && domainScore >= 0.35) {
      risk = "high";
      reasons.push(`shares "${nameHits[0]}" and covers the same domain (${Math.round(domainScore * 100)}%)`);
    } else if (supportsForever && domainScore >= 0.55 && mustScore >= 0.2) {
      risk = "high";
      reasons.push(`covers ${Math.round(domainScore * 100)}% of the domain terms`);
    } else if (supportsForever && mustScore >= 0.6) {
      risk = "high";
      reasons.push(`covers ${Math.round(mustScore * 100)}% of the must-have wording`);
    } else if (nameScore >= 0.5 || domainScore >= 0.5 || mustScore >= 0.45) {
      risk = "medium";
      reasons.push("partial overlap with the subject/domain");
    } else if (nameScore >= 0.33 || domainScore >= 0.3 || mustScore >= 0.3) {
      risk = "medium";
      reasons.push("weak overlap with the subject/domain");
    }

    return {
      ...candidate,
      relevance: {
        nameScore: Number(nameScore.toFixed(2)),
        domainScore: Number(domainScore.toFixed(2)),
        mustScore: Number(mustScore.toFixed(2)),
        risk,
        nameHits,
        domainHits: domainHits.slice(0, 8),
        reasons,
      },
    };
  });

  const sorted = [...evaluated].sort(
    (a, b) =>
      RISK_ORDER[a.relevance.risk] - RISK_ORDER[b.relevance.risk] ||
      b.relevance.nameScore + b.relevance.domainScore - (a.relevance.nameScore + a.relevance.domainScore),
  );
  const overall = sorted[0]?.relevance.risk ?? "low";
  return {
    risk: overall,
    stopRecommended: overall === "high",
    evaluated,
    closest: sorted.slice(0, 5).map((candidate) => ({
      name: candidate.name,
      url: candidate.url,
      source: candidate.source,
      supportsForever: candidate.supportsForever,
      ...candidate.relevance,
    })),
  };
}

export async function searchCurseForge(query, options = {}) {
  const { pageSize = 20 } = options;
  const apiKey = options.apiKey ?? process.env.CURSEFORGE_API_KEY;
  if (!apiKey) {
    const hint = process.env.CF_API_TOKEN
      ? "CURSEFORGE_API_KEY is not set (CF_API_TOKEN is a file-upload token and cannot search)"
      : "CURSEFORGE_API_KEY is not set";
    return { source: "curseforge", ok: false, blocked: hint, candidates: [] };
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
        supportsForever: versions.includes(FOREVER.curseforgeGameVersion) || foreverSupportFromText(summary),
        evidence: versions.includes(FOREVER.curseforgeGameVersion)
          ? `CurseForge file index includes game version ${FOREVER.curseforgeGameVersion}`
          : "",
        tags: versions,
      });
    });
    return { source: "curseforge", ok: true, candidates, total: data?.pagination?.totalCount ?? candidates.length };
  } catch (error) {
    return { source: "curseforge", ok: false, blocked: error.message, candidates: [] };
  }
}

export async function searchGitHub(query, options = {}) {
  const { perPage = 15 } = options;
  const token = String(options.token ?? process.env.GITHUB_TOKEN ?? "").trim();
  const q = encodeURIComponent(`${query} (wow OR warcraft) addon`);
  const url = `${GITHUB_API}/search/repositories?q=${q}&sort=stars&order=desc&per_page=${perPage}`;
  const headers = (withToken) => ({
    accept: "application/vnd.github+json",
    ...(withToken ? { authorization: `Bearer ${token}` } : {}),
  });
  const toResult = (data, note) => {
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
    return {
      source: "github",
      ok: true,
      candidates,
      total: data?.total_count ?? candidates.length,
      ...(note ? { note } : {}),
    };
  };
  try {
    const { data } = await fetchJson(url, { headers: headers(Boolean(token)) });
    return toResult(data);
  } catch (error) {
    const rejectedToken = Boolean(token) && /HTTP 40[13]/.test(error.message);
    if (!rejectedToken) {
      return { source: "github", ok: false, blocked: error.message, candidates: [] };
    }
    // A stale or revoked GITHUB_TOKEN must not blind the duplicate check:
    // anonymous search still works (rate-limited), so retry without the header.
    try {
      const { data } = await fetchJson(url, { headers: headers(false) });
      return toResult(
        data,
        "GITHUB_TOKEN was rejected (HTTP 401/403); searched GitHub anonymously. " +
          "Replace the token in .env to raise the rate limit.",
      );
    } catch (anonymousError) {
      return {
        source: "github",
        ok: false,
        blocked:
          `GITHUB_TOKEN rejected (${error.message.split("\n")[0]}), ` +
          `and the anonymous retry also failed: ${anonymousError.message}. ` +
          "Set a valid GITHUB_TOKEN in .env; anonymous GitHub search is rate-limited to a few queries per minute.",
        candidates: [],
      };
    }
  }
}

async function azerothDirectoryEntries(maxPages) {
  const cached = await readJsonIfExists(DIRECTORY_CACHE);
  const fresh = cached?.fetchedAt && Date.now() - Date.parse(cached.fetchedAt) < DIRECTORY_TTL_MS;
  const entries = fresh ? cached.entries ?? [] : [];
  const bySlug = new Map(entries.map((entry) => [entry.slug, entry]));
  const startPage = fresh ? Number(cached.pages ?? 0) + 1 : 1;
  let fetched = false;

  for (let page = startPage; page <= maxPages; page += 1) {
    const url = page === 1 ? "https://azeroth.wiki/forever/addons" : `https://azeroth.wiki/forever/addons/page/${page}`;
    try {
      const { text } = await fetchText(url);
      const links = [...text.matchAll(/href="\/forever\/addons\?addon=([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
      for (const link of links) {
        const name = stripTags(link[2]);
        if (!name) continue;
        bySlug.set(link[1], { name, slug: link[1] });
        fetched = true;
      }
    } catch {
      break;
    }
  }

  const merged = [...bySlug.values()];
  if (fetched) {
    await writeJson(DIRECTORY_CACHE, { fetchedAt: nowIso(), pages: maxPages, entries: merged });
  }
  return merged;
}

async function curatedForeverEntries(terms) {
  try {
    const { text } = await fetchText("https://wowforeveraddons.com/best");
    const blocks = [...text.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    const candidates = [];
    for (const block of blocks) {
      const link = block.match(/href="\/addons\/([a-z0-9-]+)"/i);
      if (!link) continue;
      const body = stripTags(block);
      const name = body.replace(/^\d+\s*/, "").split(/\b(?:Essential|Leveling|Dungeons|UI|PvP)\b/)[0].trim() || link[1];
      if (!terms.some((term) => tokenize(name).includes(term))) continue;
      candidates.push(
        normalizeCandidate({
          name,
          slug: link[1],
          url: `https://wowforeveraddons.com/addons/${link[1]}`,
          summary: body,
          source: "wowforeveraddons",
          supportsForever: /Forever version/i.test(body),
          evidence: "Curated Forever list marks a Forever version",
        }),
      );
    }
    return candidates;
  } catch {
    return [];
  }
}

export async function searchForeverDirectory(requirement, options = {}) {
  const { maxPages = 6 } = options;
  const { terms } = buildResearchQueries(requirement);
  if (!terms.length) {
    return { source: "forever-directory", ok: true, candidates: [], total: 0, scanned: 0 };
  }
  try {
    const entries = await azerothDirectoryEntries(maxPages);
    const fromAzeroth = entries
      .filter((entry) => terms.some((term) => tokenize(entry.name).includes(term)))
      .map((entry) =>
        normalizeCandidate({
          name: entry.name,
          slug: entry.slug,
          url: `https://azeroth.wiki/forever/addons?addon=${entry.slug}`,
          summary: "",
          source: "azeroth.wiki",
          supportsForever: true,
          evidence: "Listed in the Forever addon directory",
        }),
      );
    const curated = await curatedForeverEntries(terms);
    return {
      source: "forever-directory",
      ok: true,
      candidates: mergeCandidates([fromAzeroth, curated]),
      total: fromAzeroth.length + curated.length,
      scanned: entries.length,
    };
  } catch (error) {
    return { source: "forever-directory", ok: false, blocked: error.message, candidates: [] };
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

export async function researchExistingAddons(requirementInput, options = {}) {
  const requirement =
    typeof requirementInput === "string" ? { name: requirementInput } : { ...(requirementInput ?? {}) };
  const built = buildResearchQueries(requirement);
  const queries = options.query
    ? [String(options.query)]
    : Array.isArray(options.queries) && options.queries.length
      ? options.queries.map(String)
      : built.queries;
  const includeCurseForge = options.includeCurseForge !== false;
  const includeGitHub = options.includeGitHub !== false;
  const includeDirectory = options.includeDirectory !== false;
  const maxPages = Number(options.maxPages ?? 6);
  const startedAt = nowIso();
  const groups = [];

  // Sequential on purpose: GitHub's search API applies a secondary rate limit
  // to bursts, and a burst here would silently shrink the candidate set.
  for (const query of queries) {
    if (includeCurseForge) groups.push(await searchCurseForge(query, options));
    if (includeGitHub) groups.push(await searchGitHub(query, options));
  }
  if (includeDirectory) groups.push(await searchForeverDirectory(requirement, { maxPages }));

  const merged = mergeCandidates(groups);
  const assessment = assessDuplicateRisk(merged, requirement);
  const candidates = assessment.evaluated
    .filter((candidate) => {
      const relevance = candidate.relevance;
      return relevance.nameScore > 0 || relevance.domainScore > 0 || relevance.mustScore > 0;
    })
    .map((candidate) => {
      const relevance = candidate.relevance;
      return {
        ...candidate,
        keywordScore: relevance.domainScore,
        foreverConfidence: candidate.supportsForever
          ? candidate.foreverEvidence
            ? "high"
            : "medium"
          : "none",
        score: Number(
          (
            (relevance.nameScore * 0.5 + relevance.domainScore * 0.3 + relevance.mustScore * 0.2) * 60 +
            (candidate.supportsForever ? 25 : 0) +
            Math.min(20, Math.log10(Math.max(1, candidate.downloads)) * 5)
          ).toFixed(1),
        ),
      };
    })
    .sort((a, b) => b.score - a.score);

  // One row per source, not per query: the artifact is read by humans and
  // agents, and nine duplicate "curseforge: blocked" rows hide the signal.
  const sourceRows = new Map();
  for (const group of groups) {
    const row = sourceRows.get(group.source) ?? {
      source: group.source,
      ok: true,
      blocked: null,
      count: 0,
      attempts: 0,
      note: null,
    };
    row.attempts += 1;
    row.count += group.candidates?.length ?? 0;
    if (group.note) row.note = group.note;
    if (!group.ok) {
      row.ok = false;
      row.blocked = row.blocked ?? group.blocked ?? "unavailable";
    }
    sourceRows.set(group.source, row);
  }
  const sources = [...sourceRows.values()].map(({ note, ...row }) => (note ? { ...row, note } : row));
  const blockedSources = sources.filter((source) => !source.ok);
  const notes = blockedSources.map((source) => `${source.source}: ${source.blocked}`);

  if (blockedSources.some((source) => source.source === "curseforge")) {
    notes.push(
      "CurseForge coverage is partial: search needs the official CURSEFORGE_API_KEY. " +
        "This run cannot claim that no similar CurseForge addon exists.",
    );
  }
  if (blockedSources.length) {
    notes.push("Partial coverage: at least one source was unavailable, so absence of a match is not proof of uniqueness.");
  }
  if (assessment.stopRecommended) {
    const top = assessment.closest[0];
    notes.push(
      `STOP RECOMMENDED: ${top?.name ?? "a similar addon"} looks like an existing implementation (${top?.risk ?? "high"} risk). ` +
        "Do not scaffold a new addon; use it, contribute upstream, or override with an explicit reason.",
    );
  }

  return {
    query: queries.join(" | "),
    queries,
    terms: built.terms,
    startedAt,
    finishedAt: nowIso(),
    coverage: blockedSources.length ? "partial" : "full",
    sources,
    candidates,
    duplicateRisk: assessment.risk,
    stopRecommended: assessment.stopRecommended,
    closest: assessment.closest,
    notes,
  };
}
