import { nowIso, tokenize } from "./util.mjs";

const PERMISSIVE_LICENSES = new Set(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD", "Unlicense"]);

export function normalizeRequirement(input) {
  const requirement = typeof input === "string" ? { description: input } : { ...input };
  const mustHave = (requirement.mustHave ?? requirement.must_have ?? requirement.features ?? [])
    .map((item) => String(item).trim())
    .filter(Boolean);
  return {
    name: requirement.name ?? "Unnamed addon",
    description: requirement.description ?? "",
    mustHave,
    niceToHave: (requirement.niceToHave ?? []).map((item) => String(item).trim()).filter(Boolean),
    audience: requirement.audience ?? "Forever players",
    scope: requirement.scope ?? "small",
    client: requirement.client ?? "1.60.1",
  };
}

function phraseCoverage(phrase, text) {
  const needle = String(phrase).toLowerCase().trim();
  if (!needle) return 1;
  const haystack = String(text).toLowerCase();
  if (haystack.includes(needle)) return 1;
  const words = tokenize(needle);
  if (!words.length) return 0;
  const haystackTokens = new Set(tokenize(haystack));
  const hits = words.filter((word) => haystackTokens.has(word)).length;
  return hits / words.length;
}

function nameCoverage(requirementName, candidateName) {
  const required = tokenize(requirementName);
  if (!required.length) return 0;
  const actual = new Set(tokenize(candidateName));
  return required.filter((term) => actual.has(term)).length / required.length;
}

export function analyzeCandidate(candidate, requirement) {
  const text = `${candidate.name} ${candidate.summary ?? ""} ${(candidate.tags ?? []).join(" ")} ${(candidate.url ?? "")}`;
  const mustHave = requirement.mustHave.map((feature) => ({
    feature,
    coverage: Number(phraseCoverage(feature, text).toFixed(2)),
  }));
  const niceToHave = requirement.niceToHave.map((feature) => ({
    feature,
    coverage: Number(phraseCoverage(feature, text).toFixed(2)),
  }));
  const mustScore = mustHave.length
    ? mustHave.reduce((sum, item) => sum + item.coverage, 0) / mustHave.length
    : 0.5;
  const niceScore = niceToHave.length
    ? niceToHave.reduce((sum, item) => sum + item.coverage, 0) / niceToHave.length
    : 0;
  const updated = candidate.updatedAt ? new Date(candidate.updatedAt).getTime() : null;
  const daysSinceUpdate = updated ? Math.round((Date.now() - updated) / 86_400_000) : null;
  const maintenance =
    daysSinceUpdate == null ? "unknown" : daysSinceUpdate < 120 ? "active" : daysSinceUpdate < 400 ? "stale" : "abandoned";
  const license = candidate.license ?? null;
  const licenseRisk = license && !PERMISSIVE_LICENSES.has(license) ? (license === "GPL-3.0" || license === "GPL-2.0" ? "copyleft" : "review") : "low";

  const blockers = [];
  if (!candidate.supportsForever) blockers.push("No verified Forever build (1.60.1 / Interface 16001)");
  if (maintenance === "abandoned") blockers.push("No updates for more than a year");
  if (licenseRisk === "review") blockers.push(`License needs review: ${license}`);

  let decision = "build";
  if (candidate.supportsForever && mustScore >= 0.7 && maintenance !== "abandoned") decision = "adopt";
  else if (candidate.supportsForever && mustScore >= 0.35) decision = "extend";
  else if (mustScore >= 0.5 || (mustScore >= 0.3 && candidate.downloads > 50_000)) decision = "fork";

  return {
    key: candidate.key,
    name: candidate.name,
    url: candidate.url,
    source: candidate.source,
    decision,
    supportsForever: candidate.supportsForever,
    foreverEvidence: candidate.foreverEvidence ?? "",
    maintenance,
    daysSinceUpdate,
    license,
    licenseRisk,
    mustHave,
    niceToHave,
    nameScore: Number(nameCoverage(requirement.name, candidate.name).toFixed(2)),
    mustScore: Number(mustScore.toFixed(2)),
    niceScore: Number(niceScore.toFixed(2)),
    blockers,
    downloads: candidate.downloads ?? 0,
    summary: candidate.summary ?? "",
  };
}

export function decide(candidates, requirementInput, options = {}) {
  const requirement = normalizeRequirement(requirementInput);
  const analyzed = candidates
    .map((candidate) => analyzeCandidate(candidate, requirement))
    .sort((a, b) => {
      const order = { adopt: 0, extend: 1, fork: 2, build: 3 };
      return order[a.decision] - order[b.decision] || b.mustScore - a.mustScore;
    });

  const best = analyzed.find((item) => item.decision === "adopt") ??
    analyzed.find((item) => item.decision === "extend") ??
    analyzed.find((item) => item.decision === "fork") ??
    null;
  const forceRequested = Boolean(options.forceBuild);
  const forceReason = String(options.forceReason ?? "").trim();
  const override = forceRequested
    ? { requested: true, reason: forceReason || null, valid: forceReason.length > 0, at: nowIso() }
    : null;
  // An invalid override must not silently become "build": keep the honest
  // research decision and let the stage gate stop with a reason.
  const primary = override?.valid ? null : best;
  const coverage = primary?.mustScore ?? 0;
  const globalDecision = primary ? primary.decision : "build";
  const duplicateRisk = options.duplicateRisk ?? "low";

  const rationale = [];
  if (forceRequested && !override.valid) {
    rationale.push(
      `Force-build was requested without a reason. The pipeline stays stopped until --reason explains why ${best?.name ?? "no candidate"} cannot be used, forked or extended.`,
    );
  } else if (forceRequested) {
    rationale.push(
      `Build-from-scratch was chosen explicitly by the operator despite the research result (closest: ${best?.name ?? "none"}). Reason: ${forceReason}.`,
    );
  } else if (!analyzed.length) {
    rationale.push("Research found no comparable addon; a new addon is justified.");
  } else if (globalDecision === "adopt") {
    rationale.push(
      `${primary.name} already ships a Forever build and covers ~${Math.round(coverage * 100)}% of the required features; adopting it is cheaper than writing a replacement.`,
    );
  } else if (globalDecision === "extend") {
    rationale.push(
      `${primary.name} ships for Forever but covers only ~${Math.round(coverage * 100)}% of the requirement; contribute a module/plugin instead of forking.`,
    );
  } else if (globalDecision === "fork") {
    rationale.push(
      `Closest match ${primary.name} covers ~${Math.round(coverage * 100)}% but ${primary.blockers.join("; ") || "needs porting"}; fork or port it.`,
    );
  } else {
    rationale.push(
      analyzed.length
        ? `No candidate both supports Forever and covers the requirement; closest is ${analyzed[0].name} (${Math.round(analyzed[0].mustScore * 100)}%, ${analyzed[0].maintenance}). Build new.`
        : "No candidate meets the bar.",
    );
  }

  const risks = [];
  if (globalDecision === "adopt") risks.push("Adoption means the feature roadmap belongs to another author.");
  if (globalDecision === "extend") risks.push("Upstream API changes can break the extension; pin versions and test each Forever patch.");
  if (globalDecision === "fork") risks.push("Fork must be relicensed/attributed correctly and re-ported on every upstream release.");
  if (globalDecision === "build") risks.push("Building from scratch needs full testing of secret-value and realm-ID edge cases.");
  if (analyzed.some((item) => item.maintenance === "stale")) risks.push("Some candidates are stale; their Forever builds may lag the current client.");

  return {
    requirement,
    analyzedAt: nowIso(),
    decision: globalDecision,
    primary,
    alternatives: analyzed.filter((item) => item !== primary).slice(0, 4),
    candidates: analyzed,
    rationale,
    risks,
    duplicateRisk,
    blocked: globalDecision !== "build",
    stopRecommended: globalDecision !== "build" || (duplicateRisk === "high" && !override?.valid),
    override,
    nextAction:
      globalDecision === "build"
        ? override?.valid
          ? `Proceed to develop a new addon. The override reason is recorded: ${forceReason}.`
          : "Proceed to develop a new addon; record why existing addons were rejected."
        : globalDecision === "adopt"
          ? "Install and configure the existing addon; do not write code. Record the decision and move to verification."
          : "Open an issue/PR upstream or fork; keep the original license and attribution.",
  };
}
