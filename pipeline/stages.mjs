import { promises as fs } from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { decide } from "../core/analyze.mjs";
import { auditAddon } from "../core/audit.mjs";
import { uploadDryRun, uploadFile } from "../core/curseforge.mjs";
import { FOREVER } from "../core/forever.mjs";
import { createRelease, createTag, publishRepo, verifyRepo } from "../core/github.mjs";
import { lintLuaDir, validateXmlDir } from "../core/lua.mjs";
import { packageAddon, readPkgmeta } from "../core/package.mjs";
import { writeDocumentation } from "../core/knowledge.mjs";
import { researchExistingAddons, assessDuplicateRisk } from "../core/research.mjs";
import { addEvent, finishStage, gate, loadRun, mutateRun, startStage, writeArtifact } from "../core/run.mjs";
import { scaffoldAddon } from "../core/scaffold.mjs";
import { isSemver, parseAddonDir, parseTocText } from "../core/toc.mjs";
import { ensureDir, exists, git, nowIso, relativeToRoot, run, slugify } from "../core/util.mjs";
import {
  bumpSemver,
  compareSemver,
  generateChangelogFromGit,
  prependChangelog,
  resolveReleaseVersion,
  setVersionInTocs,
} from "../core/version.mjs";
import { boolFlag, listFlag } from "./args.mjs";

export function addonDirFor(run) {
  return path.resolve(run.addon.dir);
}

export function checkPrerequisites(run, stage) {
  // Documentation is observational: it must be runnable on a failed run so the
  // failure and its diagnosis are recorded before they are forgotten.
  if (stage === "document") return [];
  const order = ["intake", "research", "analysis", "develop", "test", "version", "deploy", "verify", "document"];
  const index = order.indexOf(stage);
  const missing = order
    .slice(0, index)
    .filter((name) => !["passed", "skipped"].includes(run.stages[name]?.status));
  return missing;
}

function artifactName(stage) {
  return `${stage}.json`;
}

async function withStage(run, dir, stage, action) {
  const started = await startStage(run.id, stage);
  try {
    const result = await action(started.run, started.dir);
    const gates = result.gates ?? [];
    const blocked = result.blocked === true;
    const ok = !blocked && gates.every((item) => item.ok);
    const finished = await finishStage(run.id, stage, {
      status: blocked ? "blocked" : ok ? "passed" : "failed",
      artifact: result.artifact ? artifactName(stage) : undefined,
      gates,
      notes: result.stopReason ?? result.notes ?? "",
    });
    // Some stages (document) generate notes that describe the finished stage
    // itself; rewrite them once finishStage has updated run.json.
    if (typeof result.afterFinish === "function") {
      await result.afterFinish(finished.run, finished.dir);
    }
    return { ok, blocked, result, run: finished.run, dir: finished.dir };
  } catch (error) {
    await finishStage(run.id, stage, { status: "failed", notes: error.message });
    throw error;
  }
}

export async function stageResearch(run, dir, flags = {}) {
  return withStage(run, dir, "research", async (current, currentDir) => {
    const requirement = { ...current.featureSpec, name: current.name };
    const allowEmpty = boolFlag(flags["allow-empty"], false);
    const allowPartial = boolFlag(flags["allow-partial"], false);
    const research = await researchExistingAddons(requirement, {
      query: flags.query,
      includeCurseForge: !boolFlag(flags["no-curseforge"], false),
      includeGitHub: !boolFlag(flags["no-github"], false),
      includeDirectory: !boolFlag(flags["no-directory"], false),
      maxPages: Number(flags["directory-pages"] ?? 6),
      allowPartial,
    });
    research.runId = current.id;
    await writeArtifact(currentDir, artifactName("research"), research);
    const candidates = research.candidates.length;
    const closest = research.closest?.[0] ?? null;
    const blockedSources = [
      ...new Set(research.sources.filter((source) => !source.ok).map((source) => source.source)),
    ];
    const coverageComplete = research.coverage === "full" || allowPartial;
    const gates = [
      gate("research", "sources_attempted", research.sources.length > 0, `${research.sources.length} sources queried`),
      gate(
        "research",
        "coverage_complete",
        coverageComplete,
        research.coverage === "full"
          ? "all sources reachable"
          : allowPartial
            ? `partial coverage accepted (${blockedSources.join(", ") || "unknown source"})`
            : `partial coverage: ${blockedSources.join(", ") || "unknown source"} unavailable`,
      ),
      gate("research", "candidates_found", candidates > 0 || allowEmpty, `${candidates} candidates${allowEmpty ? " (empty allowed)" : ""}`),
      gate("research", "forever_classified", research.candidates.some((item) => item.supportsForever) || candidates === 0, "Forever support classified"),
      gate(
        "research",
        "duplicate_screened",
        true,
        research.stopRecommended
          ? `STOP RECOMMENDED: ${closest?.name ?? "similar addon"} (${research.duplicateRisk} risk)`
          : `${research.duplicateRisk} risk, ${research.closest?.length ?? 0} close candidates`,
      ),
    ];
    const notes = [
      ...(research.stopRecommended
        ? [
            `STOP RECOMMENDED: ${closest?.name ?? "a similar addon"} already looks like this idea${closest?.url ? ` (${closest.url})` : ""}. Do not scaffold; run analysis to compare, then use/PR/fork it.`,
          ]
        : []),
      ...research.notes,
    ];
    if (!coverageComplete) {
      const names = blockedSources.join(", ") || "an unknown source";
      return {
        artifact: true,
        blocked: true,
        gates,
        notes: notes.join("; "),
        stopReason:
          `Research coverage is partial: ${names} could not be searched, so the duplicate check is incomplete. ` +
          "Fix the source (set CURSEFORGE_API_KEY, rotate GITHUB_TOKEN) or pass --allow-partial to accept an incomplete duplicate check. " +
          "Do not scaffold a new addon until the duplicate question is answered.",
      };
    }
    return {
      artifact: true,
      gates,
      notes: notes.join("; "),
      summary: {
        candidates,
        duplicateRisk: research.duplicateRisk,
        stopRecommended: research.stopRecommended,
        coverage: research.coverage,
        queries: research.queries,
        closest: research.closest,
        top: research.candidates.slice(0, 5).map((item) => ({
          name: item.name,
          score: item.score,
          forever: item.supportsForever,
          risk: item.relevance?.risk ?? "low",
        })),
        sources: research.sources,
      },
    };
  });
}

export async function stageAnalysis(run, dir, flags = {}) {
  return withStage(run, dir, "analysis", async (current, currentDir) => {
    const researchFile = path.join(currentDir, artifactName("research"));
    const research = JSON.parse(await fs.readFile(researchFile, "utf8"));
    const duplicateRisk =
      research.duplicateRisk ?? assessDuplicateRisk(research.candidates ?? [], current.featureSpec).risk;
    const forceBuild = boolFlag(flags.build, false);
    const forceReason = String(flags.reason ?? "").trim();
    const decision = decide(research.candidates, current.featureSpec, {
      forceBuild,
      forceReason,
      duplicateRisk,
    });
    decision.runId = current.id;
    await writeArtifact(currentDir, artifactName("analysis"), decision);

    const overrideValid = Boolean(decision.override?.valid);
    const closest = decision.primary ?? research.closest?.[0] ?? null;
    let blocked = false;
    let stopReason = "";
    if (forceBuild && !overrideValid) {
      blocked = true;
      stopReason =
        "A --build override needs an explicit --reason. The pipeline will not scaffold over an existing addon without a recorded justification: " +
        'waf analysis <id> --build --reason "why this must be a new addon"';
    } else if (decision.decision !== "build") {
      blocked = true;
      stopReason =
        `Existing addon already covers this idea: ${closest?.name ?? "an existing addon"}` +
        `${closest?.url ? ` (${closest.url})` : ""}. The pipeline is stopped to avoid rebuilding it. ` +
        "Use it, open a PR/fork it, or rerun analysis with " +
        '--build --reason "why this must be new".';
    } else if (duplicateRisk === "high" && !overrideValid) {
      blocked = true;
      stopReason =
        `Research found a likely duplicate: ${closest?.name ?? "a similar addon"}` +
        `${closest?.url ? ` (${closest.url})` : ""}. The pipeline is stopped before develop. ` +
        'If this really must be new, rerun with --build --reason "why".';
    }

    const gates = [
      gate("analysis", "research_present", Array.isArray(research.candidates), `${research.candidates.length} candidates analyzed`),
      gate("analysis", "decision", ["adopt", "extend", "fork", "build"].includes(decision.decision), decision.decision),
      gate("analysis", "rationale", decision.rationale.length > 0, decision.rationale[0] ?? ""),
      gate("analysis", "no_existing_addon", !blocked, stopReason || `build: ${decision.decision}`),
      gate(
        "analysis",
        "override_recorded",
        !forceBuild || overrideValid,
        forceBuild ? decision.override?.reason ?? "reason missing" : "not requested",
      ),
      gate(
        "analysis",
        "forever_supported",
        decision.decision !== "adopt" && decision.decision !== "extend"
          ? true
          : Boolean(decision.primary?.supportsForever),
        decision.primary?.foreverEvidence || "n/a",
      ),
    ];
    const decisionRecord = {
      value: decision.decision,
      primary: decision.primary?.name ?? null,
      primaryUrl: decision.primary?.url ?? null,
      rationale: decision.rationale,
      nextAction: decision.nextAction,
      duplicateRisk,
      override: decision.override,
    };
    await mutateRun(current.id, (latest) => {
      latest.decision = decisionRecord;
      addEvent(latest, "decision", decision.decision, { primary: decision.primary?.name ?? null });
    });
    return {
      artifact: true,
      gates,
      blocked,
      stopReason,
      notes: stopReason,
      summary: {
        decision: decision.decision,
        primary: decision.primary?.name ?? null,
        duplicateRisk,
        blocked,
        stopReason,
        rationale: decision.rationale,
      },
    };
  });
}

export async function stageDevelop(run, dir, flags = {}) {
  return withStage(run, dir, "develop", async (current, currentDir) => {
    const recorded = current.decision;
    if (recorded?.value && recorded.value !== "build" && !recorded.override?.valid) {
      return {
        gates: [],
        blocked: true,
        stopReason:
          `Refusing to scaffold: analysis decision is "${recorded.value}"` +
          `${recorded.primary ? ` (${recorded.primary})` : ""}. ` +
          'Use the existing addon or rerun analysis with --build --reason "why this must be new".',
      };
    }
    let target = flags.dir ? path.resolve(flags.dir) : addonDirFor(current);
    let scaffold = null;
    const source = flags.source ? path.resolve(flags.source) : null;
    if (source) {
      if (!(await exists(source))) throw new Error(`Source addon not found: ${source}`);
      await fs.rm(target, { recursive: true, force: true });
      await fs.cp(source, target, {
        recursive: true,
        filter: (item) => !/[\\/](\.git|dist|node_modules|__pycache__)([\\/]|$)/.test(item),
      });
    } else if (boolFlag(flags.scaffold, true)) {
      scaffold = await scaffoldAddon({
        name: current.addon.name,
        title: current.name,
        description: current.featureSpec.description,
        author: flags.author ?? current.featureSpec.author ?? "YourName",
        version: current.addon.version,
        dir: target,
        githubOwner: flags.owner ?? process.env.GITHUB_OWNER,
        curseProjectId: flags["curse-id"] ?? current.addon.curseProjectId,
        wagoId: flags["wago-id"],
        force: boolFlag(flags.force, false),
        gitInit: boolFlag(flags["git-init"], true),
      });
    }

    const validation = await parseAddonDir(target, { profile: "forever" });
    const lua = await lintLuaDir(target);
    const xml = await validateXmlDir(target);
    await mutateRun(current.id, (latest) => {
      latest.addon.dir = relativeToRoot(target);
      if (validation.meta?.version) latest.addon.version = validation.meta.version;
    });
    const payload = {
      dir: relativeToRoot(target),
      scaffold: scaffold?.files ?? null,
      validation: { errors: validation.errors, warnings: validation.warnings, profile: validation.profile },
      lua: { ok: lua.ok, errors: lua.errors, warnings: lua.warnings, files: lua.files },
      xml: { ok: xml.ok, errors: xml.errors, files: xml.files },
    };
    await writeArtifact(currentDir, artifactName("develop"), payload);
    const gates = [
      gate("develop", "addon_dir", await exists(target), relativeToRoot(target)),
      gate("develop", "toc_present", Boolean(validation.main), validation.main?.fileName ?? "missing"),
      gate("develop", "toc_interface", validation.interfaceNumbers.includes(FOREVER.interface), `Interface ${validation.interfaceNumbers.join(", ") || "missing"}`),
      gate("develop", "toc_files", validation.ok, validation.errors.map((item) => item.message).join("; ") || "all files present"),
      gate("develop", "lua_lint", lua.ok, lua.errors.map((item) => `${item.file}:${item.line} ${item.message}`).join("; ") || "clean"),
      gate("develop", "xml_valid", xml.ok, xml.errors.map((item) => item.message).join("; ") || "clean"),
    ];
    return { artifact: true, gates, summary: payload };
  });
}

export async function stageTest(run, dir, flags = {}) {
  return withStage(run, dir, "test", async (current, currentDir) => {
    const target = flags.dir ? path.resolve(flags.dir) : addonDirFor(current);
    const strict = boolFlag(flags.strict, false);
    const audit = await auditAddon(target);
    const pkg = await packageAddon(target, {
      outDir: path.join(currentDir, "dist"),
      version: current.addon.version,
    });
    const unzipped = unzipSync(new Uint8Array(await fs.readFile(pkg.zipPath)));
    const names = Object.keys(unzipped);
    const tocEntry = names.find((name) => /\.toc$/i.test(name) && !/_camelot\.toc$/i.test(name));
    const tocText = tocEntry ? Buffer.from(unzipped[tocEntry]).toString("utf8") : "";
    const toc = tocText ? parseTocText(tocText, path.basename(tocEntry)) : null;
    const payload = {
      audit: {
        ok: audit.ok,
        available: audit.available,
        mode: audit.mode ?? (audit.available ? "external" : "fallback"),
        errors: audit.errors,
        warnings: audit.warnings,
        message: audit.message ?? null,
      },
      package: { zip: relativeToRoot(pkg.zipPath), sha256: pkg.sha256, size: pkg.size, files: pkg.files.length },
      zip: {
        entries: names.length,
        toc: tocEntry ?? null,
        interface: toc?.meta.interfaceNumbers ?? [],
        topLevel: [...new Set(names.map((name) => name.split("/")[0]))],
      },
    };
    await writeArtifact(currentDir, artifactName("test"), payload);
    const gates = [
      gate("test", "audit_errors", audit.errors.length === 0, `${audit.errors.length} errors${audit.available ? "" : " (offline fallback)"}`),
      gate("test", "audit_warnings", strict ? audit.warnings.length === 0 : true, `${audit.warnings.length} warnings${strict ? " (strict)" : ""}`),
      gate("test", "package_build", pkg.ok && pkg.size > 0, `${pkg.zipName} (${pkg.size} bytes)`),
      gate("test", "zip_toc", Boolean(toc), tocEntry ?? "no TOC inside zip"),
      gate("test", "zip_interface", (toc?.meta.interfaceNumbers ?? []).includes(FOREVER.interface), `Interface ${toc?.meta.interfaceNumbers?.join(", ") ?? "missing"}`),
      gate("test", "zip_layout", payload.zip.topLevel.length === 1, `top-level folders: ${payload.zip.topLevel.join(", ")}`),
    ];
    return { artifact: true, gates, summary: payload };
  });
}

export async function stageVersion(run, dir, flags = {}) {
  return withStage(run, dir, "version", async (current, currentDir) => {
    const target = flags.dir ? path.resolve(flags.dir) : addonDirFor(current);
    const validation = await parseAddonDir(target, { profile: "forever" });
    const currentVersion = flags.current ?? validation.meta?.version ?? current.addon.version;
    const targetVersion = resolveReleaseVersion(currentVersion, {
      set: flags.set,
      bump: flags.bump,
      allowDowngrade: boolFlag(flags.allowDowngrade, false),
    });

    const tocUpdate = await setVersionInTocs(target, targetVersion);
    let changelogSource = "manual";
    let notes = listFlag(flags.notes, []).join("\n") || String(flags.notes ?? "");
    if (!notes) {
      const lastTag = (await git(["describe", "--tags", "--abbrev=0"], { cwd: target, allowFailure: true })).stdout.trim();
      const generated = await generateChangelogFromGit(target, { since: lastTag || undefined });
      if (generated.ok && generated.text) {
        notes = generated.text;
        changelogSource = lastTag ? `git ${lastTag}..HEAD` : "git history";
      }
    }
    const changelog = await prependChangelog(target, targetVersion, notes);
    let tagResult = null;
    if (boolFlag(flags.tag, false)) {
      const tag = String(flags["tag-name"] ?? targetVersion);
      const existing = await git(["tag", "--list", tag], { cwd: target, allowFailure: true });
      if (existing.stdout.trim()) {
        tagResult = { ok: false, tag, error: "tag already exists" };
      } else {
        const created = await git(["tag", "-a", tag, "-m", tag], { cwd: target, allowFailure: true });
        tagResult = { ok: created.ok, tag, error: created.ok ? null : created.stderr };
      }
    }
    await mutateRun(current.id, (latest) => {
      latest.addon.version = targetVersion;
    });
    const payload = {
      from: currentVersion,
      to: targetVersion,
      tocFiles: tocUpdate.changed,
      changelog: { file: relativeToRoot(changelog.file), changed: changelog.changed, source: changelogSource },
      notes,
      tag: tagResult,
    };
    await writeArtifact(currentDir, artifactName("version"), payload);
    const gates = [
      gate("version", "semver", isSemver(targetVersion), targetVersion),
      gate(
        "version",
        "toc_updated",
        tocUpdate.changed.length > 0 || tocUpdate.alreadyCurrent === true,
        tocUpdate.changed.length ? tocUpdate.changed.join(", ") : `already at ${targetVersion}`,
      ),
      gate("version", "changelog", changelog.changed || changelog.reason === "version already present", changelog.changed ? "updated" : changelog.reason ?? "unchanged"),
      gate("version", "tag", tagResult ? tagResult.ok : true, tagResult ? tagResult.error ?? tagResult.tag : "not requested"),
    ];
    return { artifact: true, gates, summary: payload };
  });
}

export async function stageDeploy(run, dir, flags = {}) {
  return withStage(run, dir, "deploy", async (current, currentDir) => {
    const live = boolFlag(flags.live, false);
    const target = flags.dir ? path.resolve(flags.dir) : addonDirFor(current);
    const owner = flags.owner ?? process.env.GITHUB_OWNER ?? "YOUR_GITHUB_NAME";
    const repo = flags.repo ?? slugify(current.addon.name);
    const cfProject = flags["curse-id"] ?? current.addon.curseProjectId ?? process.env.CURSEFORGE_PROJECT_ID ?? null;
    const wagoId = flags["wago-id"] ?? current.addon.wagoId ?? process.env.WAGO_PROJECT_ID ?? null;
    const tag = flags.tag ?? current.addon.version;
    const firstUploadManual = boolFlag(flags["first-upload-manual"], false);
    const manualConfirmed = boolFlag(flags["manual-upload-confirmed"], false);

    const pkg = await packageAddon(target, { outDir: path.join(currentDir, "dist"), version: current.addon.version });
    const deploy = {
      at: nowIso(),
      live,
      tag,
      zip: { file: relativeToRoot(pkg.zipPath), sha256: pkg.sha256, size: pkg.size },
      github: null,
      curseforge: null,
      manualUploadRequired: firstUploadManual && !manualConfirmed,
    };

    // GitHub: dry-run by default, never push without an explicit --live.
    if (owner === "YOUR_GITHUB_NAME" && live) {
      deploy.github = { ok: false, error: "Set --owner or GITHUB_OWNER before a live deploy" };
    } else {
      deploy.github = await publishRepo(target, {
        owner,
        name: repo,
        description: current.featureSpec.description,
        private: boolFlag(flags.private, false),
        token: process.env.GITHUB_TOKEN,
        dryRun: !live,
      });
    }

    // Tag through the GitHub API (no local git binary needed); the tag triggers the release workflow.
    if (live && deploy.github?.ok && deploy.github.commitSha) {
      deploy.tagPush = await createTag(owner, repo, tag, deploy.github.commitSha, process.env.GITHUB_TOKEN);
      if (deploy.tagPush.ok) {
        deploy.release = await createRelease(owner, repo, {
          tag,
          title: `${current.addon.name} ${current.addon.version}`,
          body: `Forever ${FOREVER.clientVersion} / Interface ${FOREVER.interface}`,
          token: process.env.GITHUB_TOKEN,
          dryRun: false,
        });
      }
    }

    // CurseForge: first upload is manual by platform policy.
    const cfOptions = {
      projectId: cfProject,
      zipPath: pkg.zipPath,
      changelog: listFlag(flags.notes, []).join("\n") || "Release " + current.addon.version,
      displayName: `${current.addon.name} ${current.addon.version} (Forever)`,
      releaseType: flags["release-type"] ?? "release",
      token: process.env.CF_API_TOKEN ?? process.env.CURSEFORGE_API_KEY,
    };
    if (!cfProject) {
      deploy.curseforge = { ok: false, error: "No CurseForge project id (--curse-id / ## X-Curse-Project-ID)" };
    } else if (!live) {
      deploy.curseforge = await uploadDryRun({ ...cfOptions, token: cfOptions.token });
    } else if (firstUploadManual && !manualConfirmed) {
      deploy.curseforge = {
        ok: true,
        manual: true,
        projectUrl: `https://authors.curseforge.com/#/projects/${cfProject}/files`,
        instructions: "Upload the zip manually once, tick Forever 1.60.1, then re-run with --manual-upload-confirmed",
      };
    } else if (firstUploadManual && manualConfirmed) {
      deploy.curseforge = { ok: true, manual: true, confirmed: true, projectId: cfProject, fileId: null };
    } else {
      deploy.curseforge = await uploadFile(cfOptions);
    }

    if (wagoId) deploy.wago = { id: wagoId, note: "Wago upload runs in the GitHub release workflow via WAGO_API_TOKEN" };
    await mutateRun(current.id, (latest) => {
      if (owner !== "YOUR_GITHUB_NAME") latest.addon.repo = `${owner}/${repo}`;
      latest.addon.curseProjectId = cfProject;
      if (wagoId) latest.addon.wagoId = wagoId;
    });
    await writeArtifact(currentDir, artifactName("deploy"), deploy);

    const githubOk = live ? Boolean(deploy.github?.ok) : Boolean(deploy.github?.ok || deploy.github?.dryRun);
    const cfOk = live
      ? Boolean(deploy.curseforge?.ok && (deploy.curseforge.fileId || deploy.curseforge.manual || manualConfirmed))
      : Boolean(deploy.curseforge?.ok);
    const gates = [
      gate("deploy", "zip", pkg.ok && pkg.size > 0, pkg.zipName),
      gate("deploy", "github", githubOk, live ? deploy.github?.error ?? deploy.github?.repoUrl ?? "" : "dry-run"),
      gate(
        "deploy",
        "curseforge",
        cfOk,
        live
          ? deploy.curseforge?.error ?? deploy.curseforge?.projectUrl ?? ""
          : deploy.curseforge?.blockers?.length
            ? `dry-run: ${deploy.curseforge.blockers.join("; ")}`
            : "dry-run ready",
      ),
      gate("deploy", "tag", live ? Boolean(deploy.tagPush?.ok || deploy.github?.ok) : true, live ? deploy.tagPush?.error ?? tag : "dry-run"),
      gate("deploy", "live_confirmed", live ? boolFlag(flags.live, false) : true, live ? "live deploy requested" : "dry-run (use --live)"),
    ];
    return { artifact: true, gates, summary: deploy };
  });
}

export async function stageVerify(run, dir, flags = {}) {
  return withStage(run, dir, "verify", async (current, currentDir) => {
    const deployFile = path.join(currentDir, artifactName("deploy"));
    const deploy = JSON.parse(await fs.readFile(deployFile, "utf8"));
    const zipPath = path.resolve(deploy.zip.file);
    const zipExists = await exists(zipPath);
    let toc = null;
    let entries = 0;
    if (zipExists) {
      const unzipped = unzipSync(new Uint8Array(await fs.readFile(zipPath)));
      entries = Object.keys(unzipped).length;
      const tocEntry = Object.keys(unzipped).find((name) => /\.toc$/i.test(name) && !/_camelot\.toc$/i.test(name));
      if (tocEntry) toc = parseTocText(Buffer.from(unzipped[tocEntry]).toString("utf8"), path.basename(tocEntry));
    }
    const github = deploy.github?.repoUrl
      ? await verifyRepo(
          current.addon.repo?.split("/")[0] ?? process.env.GITHUB_OWNER,
          current.addon.repo?.split("/")[1] ?? slugify(current.addon.name),
          process.env.GITHUB_TOKEN,
          { branch: "main" },
        ).catch((error) => ({ ok: false, reason: error.message }))
      : null;
    const payload = {
      zip: { exists: zipExists, entries, toc: toc?.fileName ?? null, interface: toc?.meta.interfaceNumbers ?? [] },
      github,
      curseforge: deploy.curseforge,
      live: deploy.live,
    };
    await writeArtifact(currentDir, artifactName("verify"), payload);
    const gates = [
      gate("verify", "zip_present", zipExists, deploy.zip.file),
      gate("verify", "zip_interface", (toc?.meta.interfaceNumbers ?? []).includes(FOREVER.interface), `Interface ${toc?.meta.interfaceNumbers?.join(", ") ?? "missing"}`),
      gate("verify", "zip_installable", Boolean(toc) && entries > 0, `${entries} entries`),
      gate("verify", "github_reachable", deploy.live ? Boolean(github?.ok) : true, github?.reason ?? github?.repoUrl ?? "dry-run"),
      gate("verify", "curseforge_tracked", deploy.live ? Boolean(deploy.curseforge?.ok) : true, deploy.curseforge?.projectUrl ?? "dry-run"),
    ];
    return { artifact: true, gates, summary: payload };
  });
}

export async function stageDocument(run, dir, flags = {}) {
  return withStage(run, dir, "document", async (current, currentDir) => {
    const vaultDir = flags.vault ? path.resolve(String(flags.vault)) : undefined;
    const report = await writeDocumentation(current, currentDir, { vaultDir });
    const expectedDiagnostics = report.attemptedStages;
    const rel = (file) => relativeToRoot(file);
    const payload = {
      vault: { dir: rel(report.vault.dir), ready: report.vault.ready, created: report.vault.created },
      notes: { run: rel(report.notes.run), addon: rel(report.notes.addon), home: rel(report.notes.home) },
      errors: report.errors.map((error) => ({ ...error, file: rel(error.file) })),
      diagnostics: report.diagnostics.map((item) => ({ ...item, file: rel(item.file) })),
      releases: report.releases.map((item) => ({ ...item, file: rel(item.file) })),
      counts: report.counts,
      attemptedStages: report.attemptedStages,
      links: report.links,
      index: report.index,
      known: report.known,
    };
    await writeArtifact(currentDir, artifactName("document"), payload);
    const gates = [
      gate("document", "vault_ready", report.vault.ready, payload.vault.dir),
      gate(
        "document",
        "notes_written",
        Boolean(report.notes.run) && Boolean(report.notes.addon),
        `${report.notes.run ? "run" : "no-run"} + ${report.notes.addon ? "addon" : "no-addon"}`,
      ),
      gate(
        "document",
        "diagnostics_logged",
        report.diagnostics.length === expectedDiagnostics,
        `${report.diagnostics.length}/${expectedDiagnostics} stages`,
      ),
      gate(
        "document",
        "errors_indexed",
        report.index.missingErrors.length === 0,
        report.index.missingErrors.join(", ") || `${report.errors.length} errors`,
      ),
      gate(
        "document",
        "links_resolve",
        report.links.ok,
        report.links.broken.slice(0, 3).join("; ") || `${report.links.checked} links`,
      ),
    ];
    return {
      artifact: true,
      gates,
      summary: payload,
      afterFinish: async (finishedRun, finishedDir) => {
        await writeDocumentation(finishedRun, finishedDir, { vaultDir });
      },
    };
  });
}

export const STAGE_HANDLERS = {
  research: stageResearch,
  analysis: stageAnalysis,
  develop: stageDevelop,
  test: stageTest,
  version: stageVersion,
  deploy: stageDeploy,
  verify: stageVerify,
  document: stageDocument,
};

export async function runStage(idOrSlug, stage, flags = {}) {
  const handler = STAGE_HANDLERS[stage];
  if (!handler) throw new Error(`Stage "${stage}" is not runnable via CLI (use init/status/next)`);
  const { run, dir } = await loadRun(idOrSlug);
  const missing = checkPrerequisites(run, stage);
  if (missing.length && !boolFlag(flags.force, false)) {
    throw new Error(`Prerequisites not met for ${stage}: ${missing.join(", ")} (use --force to override)`);
  }
  return handler(run, dir, flags);
}
