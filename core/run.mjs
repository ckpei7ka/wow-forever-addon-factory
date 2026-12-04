import { promises as fs } from "node:fs";
import path from "node:path";
import { withLock } from "./lock.mjs";
import { ensureDir, nowIso, readJsonIfExists, RUNS_DIR, slugify, writeJson } from "./util.mjs";

export const STAGES = ["intake", "research", "analysis", "develop", "test", "version", "deploy", "verify", "document"];

export const STAGE_META = {
  intake: { title: "Intake", description: "Capture the addon idea, target player problem and acceptance criteria." },
  research: { title: "Research", description: "Find existing or similar addons so we do not rebuild what already exists." },
  analysis: { title: "Analysis", description: "Score candidates against the requirement and decide adopt / extend / fork / build." },
  develop: { title: "Develop", description: "Scaffold or fork, implement, and validate TOC + Lua + XML." },
  test: { title: "Test", description: "Independent audit, lint, packaging smoke test, Forever-specific edge cases." },
  version: { title: "Version", description: "Semver bump, changelog, tag, release notes." },
  deploy: { title: "Deploy", description: "Push to its own GitHub repository and upload to CurseForge (dry-run by default)." },
  verify: { title: "Verify", description: "Prove the release exists, the zip is installable and the CurseForge file is tagged 1.60.1." },
  document: { title: "Document", description: "Write the run, addon, release, diagnostic and error notes into the Obsidian knowledge vault." },
};

export function emptyStages() {
  return Object.fromEntries(
    STAGES.map((stage) => [
      stage,
      { status: "pending", attempts: 0, startedAt: null, finishedAt: null, artifact: null, gates: [], notes: "" },
    ]),
  );
}

export async function newRun(input) {
  const name = input.name ?? "Untitled Addon";
  const slug = input.slug ?? slugify(name);
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const id = input.id ?? `${date}-${slug}`;
  const dir = path.join(RUNS_DIR, id);
  await ensureDir(dir);
  const run = {
    id,
    slug,
    name,
    goal: input.goal ?? "",
    createdAt: nowIso(),
    updatedAt: nowIso(),
    status: "active",
    client: input.client ?? "1.60.1",
    featureSpec: {
      name,
      description: input.description ?? input.goal ?? "",
      mustHave: input.mustHave ?? [],
      niceToHave: input.niceToHave ?? [],
      audience: input.audience ?? "Forever players",
      scope: input.scope ?? "small",
    },
    addon: {
      dir: input.addonDir ?? path.join("addons", name),
      name: input.addonName ?? name,
      title: input.title ?? name,
      version: input.version ?? "0.1.0",
      repo: input.repo ?? null,
      curseProjectId: input.curseProjectId ?? null,
    },
    stages: emptyStages(),
    artifacts: {},
    events: [{ at: nowIso(), type: "run.created", detail: `Run ${id} created` }],
  };
  await writeJson(path.join(dir, "run.json"), run);
  await writeJson(path.join(dir, "spec.json"), run.featureSpec);
  return { run, dir };
}

export async function runPath(idOrSlug) {
  const direct = path.join(RUNS_DIR, idOrSlug);
  if (await readJsonIfExists(path.join(direct, "run.json"))) return direct;
  const entries = await fs.readdir(RUNS_DIR, { withFileTypes: true }).catch(() => []);
  const match = entries.find((entry) => entry.isDirectory() && entry.name === idOrSlug);
  if (match) return path.join(RUNS_DIR, match.name);
  throw new Error(`Run not found: ${idOrSlug}`);
}

export async function loadRun(idOrSlug) {
  const dir = await runPath(idOrSlug);
  return { run: await readRun(dir), dir };
}

async function readRun(dir) {
  const run = await readJsonIfExists(path.join(dir, "run.json"));
  if (!run) throw new Error(`run.json not found in ${dir}`);
  // Runs created before a stage was added are migrated in memory; the next
  // mutation persists the migration. Reading alone must not write, otherwise a
  // concurrent reader could overwrite a writer's stage update.
  migrateRun(run);
  return run;
}

function migrateRun(run) {
  if (!run.stages || typeof run.stages !== "object") run.stages = {};
  for (const stage of STAGES) {
    if (!run.stages[stage]) {
      run.stages[stage] = { status: "pending", attempts: 0, startedAt: null, finishedAt: null, artifact: null, gates: [], notes: "" };
    }
  }
  if (!run.artifacts || typeof run.artifacts !== "object") run.artifacts = {};
  if (!Array.isArray(run.events)) run.events = [];
  return run;
}

export function runLockPath(dir) {
  return path.join(dir, "run.json.lock");
}

/**
 * Read-modify-write one run under an exclusive file lock. Every code path that
 * changes run.json must go through this function: two MCP calls editing the same
 * run used to race on loadRun -> saveRun and silently drop events or gates.
 *
 * @template T
 * @param {string} idOrSlug
 * @param {(run: object) => T | Promise<T>} mutator
 * @param {{timeoutMs?: number, staleMs?: number}} [options]
 */
export async function mutateRun(idOrSlug, mutator, options = {}) {
  const dir = await runPath(idOrSlug);
  return withLock(
    runLockPath(dir),
    async () => {
      const run = await readRun(dir);
      const result = await mutator(run);
      await saveRun(run, dir);
      return { run, dir, result };
    },
    { ...options, reason: `run:${idOrSlug}` },
  );
}

export async function saveRun(run, dir) {
  run.updatedAt = nowIso();
  await writeJson(path.join(dir ?? (await runPath(run.id)), "run.json"), run);
  return run;
}

export async function addEvent(run, type, detail, data) {
  run.events.push({ at: nowIso(), type, detail, ...(data ? { data } : {}) });
  if (run.events.length > 500) run.events = run.events.slice(-500);
}

export async function startStage(idOrSlug, stage) {
  if (!STAGES.includes(stage)) throw new Error(`Unknown stage: ${stage}`);
  const { run, dir, result } = await mutateRun(idOrSlug, (run) => {
    const record = run.stages[stage];
    if (record.status === "passed" || record.status === "skipped") {
      return { skipped: true, reason: `Stage ${stage} already ${record.status}` };
    }
    record.status = "in_progress";
    record.attempts += 1;
    record.startedAt = nowIso();
    addEvent(run, "stage.started", `${stage} attempt ${record.attempts}`);
    return { skipped: false };
  });
  if (result.skipped) return { run, dir, skipped: true, reason: result.reason };
  return { run, dir };
}

export async function finishStage(idOrSlug, stage, options = {}) {
  const status = options.status ?? "passed";
  if (!["passed", "failed", "blocked", "skipped"].includes(status)) throw new Error(`Bad stage status: ${status}`);
  const { run, dir } = await mutateRun(idOrSlug, (run) => {
    const record = run.stages[stage];
    if (!record) throw new Error(`Unknown stage: ${stage}`);
    record.status = status;
    record.finishedAt = nowIso();
    if (options.artifact !== undefined) {
      record.artifact = options.artifact;
      if (options.artifact) run.artifacts[stage] = options.artifact;
    }
    if (options.gates) record.gates = options.gates;
    if (options.notes !== undefined) record.notes = options.notes;
    if (status === "passed" || status === "skipped") {
      const index = STAGES.indexOf(stage);
      if (index === STAGES.length - 1) {
        // The last stage may pass (document) while an earlier one is blocked or
        // failed. Never let that overwrite a stopped pipeline with "done".
        const incomplete = STAGES.some((item) => {
          const itemStatus = run.stages[item]?.status;
          return itemStatus !== "passed" && itemStatus !== "skipped";
        });
        run.status = incomplete ? "blocked" : "done";
      }
    }
    if (status === "failed" || status === "blocked") run.status = "blocked";
    addEvent(run, `stage.${status}`, `${stage} ${status}`, options.gates ? { gates: options.gates } : undefined);
  });
  return { run, dir };
}

export function gate(stage, id, ok, detail = "") {
  return { id, ok: Boolean(ok), detail, at: nowIso() };
}

export function currentStage(run) {
  for (const stage of STAGES) {
    const status = run.stages[stage]?.status;
    if (status !== "passed" && status !== "skipped") return stage;
  }
  return "done";
}

export function nextStage(run) {
  const current = currentStage(run);
  if (current === "done") return null;
  const index = STAGES.indexOf(current);
  return { stage: current, index, meta: STAGE_META[current], prerequisites: STAGES.slice(0, index) };
}

export function summary(run) {
  return {
    id: run.id,
    name: run.name,
    status: run.status,
    currentStage: currentStage(run),
    addon: run.addon,
    stages: Object.fromEntries(
      STAGES.map((stage) => [
        stage,
        {
          status: run.stages[stage]?.status,
          attempts: run.stages[stage]?.attempts,
          gates: run.stages[stage]?.gates?.filter((item) => !item.ok).map((item) => `${item.id}: ${item.detail}`) ?? [],
        },
      ]),
    ),
    updatedAt: run.updatedAt,
    createdAt: run.createdAt,
  };
}

export async function listRuns() {
  const entries = await fs.readdir(RUNS_DIR, { withFileTypes: true }).catch(() => []);
  const runs = [];
  for (const entry of entries.filter((item) => item.isDirectory())) {
    const run = await readJsonIfExists(path.join(RUNS_DIR, entry.name, "run.json"));
    if (run) runs.push(summary(run));
  }
  return runs.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export async function writeArtifact(dir, name, data) {
  const file = path.join(dir, name);
  await writeJson(file, data);
  return file;
}
