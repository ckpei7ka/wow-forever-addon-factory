#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { auditAddon } from "../core/audit.mjs";
import { AGENT_ROLES, agentModelMatrix, loadAgentModels, resolveAgentRoute, spawnArgs } from "../core/agent-models.mjs";
import { uploadDryRun, uploadFile } from "../core/curseforge.mjs";
import { FOREVER, FOREVER_RULES } from "../core/forever.mjs";
import { publishRepo } from "../core/github.mjs";
import { searchKnowledge } from "../core/knowledge.mjs";
import { lintLuaDir, validateXmlDir } from "../core/lua.mjs";
import { assertArguments } from "../core/mcp-validation.mjs";
import { packageAddon } from "../core/package.mjs";
import { finishStage, listRuns, loadRun, newRun, saveRun, STAGE_META, STAGES, summary } from "../core/run.mjs";
import { assertWritablePath } from "../core/safety.mjs";
import { checkSkills } from "../core/skills.mjs";
import { parseAddonDir } from "../core/toc.mjs";
import { researchExistingAddons } from "../core/research.mjs";
import { ROOT, loadEnv, slugify } from "../core/util.mjs";
import { bumpSemver, prependChangelog, setVersionInTocs } from "../core/version.mjs";
import { runStage } from "../pipeline/stages.mjs";

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

export const SERVER_INFO = { name: "wow-addon-factory", version: packageJson.version };

const INSTRUCTIONS = [
  "Wow Forever addon factory: a deterministic pipeline (intake→research→analysis→develop→test→version→deploy→verify→document) backed by gates stored in run.json.",
  "Start with wow_forever_platform for the platform contract, then waf_init_run, then run stages in order. The gates in waf_run_status are the source of truth; do not trust prose reports that claim a stage passed.",
  "Research-first: waf_research must pass with full coverage before waf_analyze can justify waf_develop. Partial coverage (for example no CURSEFORGE_API_KEY) blocks by design; do not bypass it.",
  "Live publishing (waf_publish_github, waf_publish_curseforge, waf_deploy_stage with live=true) requires explicit human confirmation: pass confirmLive=true only after the user approved, and keep the dry-run default otherwise.",
  "Before following a skill by hand, call waf_skills_check; installed skills can drift from the repository copy, and `waf skills install --force` repairs them.",
  "Knowledge lives in resources: waf://contract is the platform and tool contract, waf://runs lists runs, waf://runs/{id} reads one run. Prompts research-review, analysis-review, test-review and release-checklist encode the review gates.",
].join("\n");

const ADVISORY_NOTE =
  "Model routing is advisory: this server never spawns agents and never applies these routes itself. A DSH preset or AgentTeams session must allow-list the route and dispatch the role; see docs/agent-roles.md.";

export const TOOLS = [
  {
    name: "wow_forever_platform",
    description: "Return the single source of truth for World of Warcraft: Forever addon development: client 1.60.1, TOC Interface 16001, project id 18, Lua 5.1, install path and the mandatory rules.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "waf_init_run",
    description: "Create a new pipeline run (one addon idea) with a feature spec and acceptance criteria. Marks intake complete. Each addon gets its own repository later.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "kebab-case run id, e.g. forever-quest-helper" },
        name: { type: "string", description: "Human addon title" },
        description: { type: "string", description: "The player problem and what the addon must do" },
        mustHave: { type: "array", items: { type: "string" }, description: "Acceptance criteria / required features" },
        niceToHave: { type: "array", items: { type: "string" } },
        addonName: { type: "string", description: "Folder/TOC base name, letters digits underscore" },
        version: { type: "string", default: "0.1.0" },
        curseProjectId: { type: "string" },
        repo: { type: "string" },
      },
      required: ["slug", "name", "description"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_list_runs",
    description: "List all pipeline runs with status, current stage and addon version.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "waf_run_status",
    description: "Full status of one run: stage states, failed gates, addon paths and events.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_next_step",
    description: "Return the next pipeline stage and the exact command to execute it.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_research",
    description: "Research stage: search CurseForge, GitHub and Forever addon directories for existing/similar addons so the factory does not rebuild what already exists. Writes research.json and gates the stage.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        query: { type: "string", description: "Override the generated search queries with one query" },
        allowEmpty: { type: "boolean", description: "Do not fail when no candidate is found (record a genuine gap)" },
        allowPartial: { type: "boolean", description: "Allow research to pass when CurseForge search is unavailable (coverage is reported as partial, not as proof of uniqueness)" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_check_duplicate",
    description: "Preflight duplicate check without creating a run: search CurseForge, GitHub and Forever directories for an addon with this name/description and report duplicateRisk (high/medium/low), coverage, the closest existing addons and a recommendation. Call this before waf_init_run; stop if risk is high, and treat partial coverage as inconclusive rather than as proof of uniqueness.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Proposed addon name" },
        description: { type: "string", description: "What the addon does (one or two sentences)" },
        mustHave: { type: "array", items: { type: "string" }, description: "Required features, used for relevance scoring" },
        query: { type: "string", description: "Override the generated search queries" },
        maxPages: { type: "number", description: "Azeroth.wiki directory pages to scan (default 6)" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_analyze",
    description: "Analysis stage: score the researched candidates against the feature spec and decide adopt / extend / fork / build. Blocks the pipeline (status blocked) when an existing addon covers the idea. Writes analysis.json with rationale and risks.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        forceBuild: { type: "boolean", description: "Force a build decision; requires reason" },
        reason: { type: "string", description: "Why a new addon is justified despite existing ones (required with forceBuild)" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_develop",
    description: "Develop stage: scaffold the Forever addon template (or copy an existing source), then validate TOC, Lua 5.1 and XML. Requires research and analysis to be passed.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        source: { type: "string", description: "Copy this addon directory instead of scaffolding" },
        force: { type: "boolean" },
        gitInit: { type: "boolean", default: true },
        author: { type: "string" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_validate",
    description: "Validate any addon directory against Forever rules: TOC Interface 16001, declared files, SavedVariables, Lua 5.1 lint (luaparse) and XML well-formedness. Does not need a run.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" } },
      required: ["dir"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_audit",
    description: "Run addon-auditor when available, otherwise the built-in Forever fallback audit. Returns errors/warnings with file and line. Use before packaging.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" } },
      required: ["dir"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_test",
    description: "Test stage: audit + package the addon into a release zip and verify the zip contains the TOC with Interface 16001 and a single top-level folder. Requires develop to be passed.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, strict: { type: "boolean" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_package",
    description: "Build the release zip directly from an addon directory (honours .pkgmeta ignore/move-folders), returning zip path, sha256, size and file count.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        outDir: { type: "string" },
        version: { type: "string" },
      },
      required: ["dir"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_bump_version",
    description: "Semver bump or explicit set, rewrite ## Version in every TOC, and prepend a changelog entry. Returns previous and new version.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        bump: { type: "string", enum: ["patch", "minor", "major", "prerelease"], default: "patch" },
        set: { type: "string" },
        notes: { type: "string" },
      },
      required: ["dir"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_version_stage",
    description: "Version stage for a run: bump/set version, update TOCs, generate changelog from git and optionally create an annotated tag.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        bump: { type: "string", enum: ["patch", "minor", "major", "prerelease"] },
        set: { type: "string" },
        tag: { type: "boolean" },
        notes: { type: "string" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_publish_github",
    description: "Create the addon's own GitHub repository and push it. Dry-run by default; a live push needs dryRun=false and GITHUB_TOKEN. Never deploys to CurseForge.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        owner: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        private: { type: "boolean", default: false },
        dryRun: { type: "boolean", default: true },
      },
      required: ["dir", "owner", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_publish_curseforge",
    description: "Upload a built zip to CurseForge tagged Forever 1.60.1. Dry-run by default. First project upload must be manual (platform policy). Live upload needs dryRun=false, confirmLive=true and CF_API_TOKEN.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        zipPath: { type: "string" },
        changelog: { type: "string" },
        displayName: { type: "string" },
        releaseType: { type: "string", enum: ["alpha", "beta", "release"], default: "release" },
        dryRun: { type: "boolean", default: true },
        confirmLive: { type: "boolean", default: false },
      },
      required: ["projectId", "zipPath"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_deploy_stage",
    description: "Deploy stage: dry-run by default (builds the zip, checks GitHub + CurseForge credentials and paths). Live requires live=true and confirmLive=true. CurseForge first upload is manual.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        owner: { type: "string" },
        repo: { type: "string" },
        curseId: { type: "string" },
        tag: { type: "string" },
        live: { type: "boolean", default: false },
        confirmLive: { type: "boolean", default: false },
        firstUploadManual: { type: "boolean", default: false },
        manualUploadConfirmed: { type: "boolean", default: false },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_verify",
    description: "Verify stage: prove the release zip exists, contains Interface 16001 and is installable, and report GitHub/CurseForge deployment state.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_document",
    description: "Document stage: write/update the Obsidian knowledge vault for a run — run note, addon note, release note, one diagnostic note per stage and one note per error signature with cause/fix/prevention, all cross-linked (release ↔ run ↔ errors ↔ diagnostics ↔ addon). Safe to re-run: manual notes outside generated blocks are preserved. For existing projects after a factory upgrade, run `waf document --all` from the CLI to rebuild every run.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        vault: { type: "string", description: "Optional vault directory (default: vault/ in the factory, or WAF_VAULT_DIR)" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_search_docs",
    description: "Search the knowledge vault by symptom or keyword before diagnosing or scanning again. Returns error, diagnostic, pattern, run and release notes with file and snippet.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Symptom, gate id, error text or keyword" },
        limit: { type: "number", default: 20 },
        vault: { type: "string" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_run_stage",
    description: "Generic stage runner for a run. Allowed stages: research, analysis, develop, test, version, deploy, verify, document. Deploy stays dry-run unless live=true and confirmLive=true.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        stage: { type: "string", enum: STAGES.filter((item) => item !== "intake") },
        flags: { type: "object", additionalProperties: true },
      },
      required: ["id", "stage"],
      additionalProperties: false,
    },
  },
  {
    name: "waf_agent_route",
    description: "Model routing for the factory agents: with a role, return that role's provider/model/reasoning_effort to pass to the agent launch (escalate=true picks the cloud fallback); without a role, return the full matrix and every route from config/agent-models.json.",
    inputSchema: {
      type: "object",
      properties: {
        role: { type: "string", description: "orchestrator | researcher | analyst | developer | tester | release-manager | deployer | documentarian" },
        escalate: { type: "boolean", default: false, description: "Pick the declared fallback route instead of the primary one" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "waf_skills_check",
    description: "Compare the skills in this checkout with the skills installed in DSH (default ~/.dsh/skills): report missing, drifted and managed skills. Run before following a skill by hand; the CLI command `waf skills install --force` repairs drift.",
    inputSchema: {
      type: "object",
      properties: {
        dest: { type: "string", description: "Skills directory to compare (default ~/.dsh/skills)" },
      },
      additionalProperties: false,
    },
  },
];

const TOOL_TITLES = {
  wow_forever_platform: "Platform contract",
  waf_init_run: "Create run",
  waf_list_runs: "List runs",
  waf_run_status: "Run status",
  waf_next_step: "Next stage",
  waf_research: "Research existing addons",
  waf_check_duplicate: "Duplicate preflight",
  waf_analyze: "Analyze candidates",
  waf_develop: "Scaffold addon",
  waf_validate: "Validate addon files",
  waf_audit: "Audit addon",
  waf_test: "Test and package",
  waf_package: "Package release",
  waf_bump_version: "Bump version",
  waf_version_stage: "Version stage",
  waf_publish_github: "Publish to GitHub",
  waf_publish_curseforge: "Publish to CurseForge",
  waf_deploy_stage: "Deploy stage",
  waf_verify: "Verify release",
  waf_document: "Document in vault",
  waf_search_docs: "Search knowledge base",
  waf_run_stage: "Run any stage",
  waf_agent_route: "Model routing",
  waf_skills_check: "Check installed skills",
};

const TOOL_ANNOTATIONS = {
  wow_forever_platform: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  waf_init_run: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  waf_list_runs: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  waf_run_status: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  waf_next_step: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  waf_research: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  waf_check_duplicate: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  waf_analyze: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  waf_develop: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  waf_validate: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  waf_audit: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  waf_test: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  waf_package: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  waf_bump_version: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  waf_version_stage: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  waf_publish_github: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  waf_publish_curseforge: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  waf_deploy_stage: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  waf_verify: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  waf_document: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  waf_search_docs: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  waf_run_stage: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  waf_agent_route: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  waf_skills_check: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

for (const tool of TOOLS) {
  const title = TOOL_TITLES[tool.name];
  const annotations = TOOL_ANNOTATIONS[tool.name];
  if (!title || !annotations) throw new Error(`Missing title or annotations for tool ${tool.name}`);
  tool.title = title;
  tool.annotations = annotations;
}

export const RESOURCES = [
  {
    uri: "waf://contract",
    name: "factory-contract",
    title: "Factory contract",
    description: "Platform constants, mandatory rules, the nine pipeline stages and the MCP tool contract as one JSON document.",
    mimeType: "application/json",
  },
  {
    uri: "waf://runs",
    name: "runs",
    title: "Pipeline runs",
    description: "Every run with status, current stage and addon version. Read one run through waf://runs/{id}.",
    mimeType: "application/json",
  },
];

export const RESOURCE_TEMPLATES = [
  {
    uriTemplate: "waf://runs/{id}",
    name: "run",
    title: "One pipeline run",
    description: "Stage states, failed gates, artifacts and recent events for a single run id.",
    mimeType: "application/json",
  },
];

export const PROMPTS = [
  {
    name: "research-review",
    title: "Research before building",
    description: "Check the idea for duplicates the research-first way and report coverage honestly.",
    arguments: [
      { name: "idea", description: "The addon idea, one or two sentences", required: true },
      { name: "runId", description: "Existing run id, when the run is already created", required: false },
    ],
  },
  {
    name: "analysis-review",
    title: "Analysis decision review",
    description: "Judge the researched candidates and require an adopt / extend / fork / build decision with evidence.",
    arguments: [{ name: "runId", description: "Run id whose analysis must be reviewed", required: true }],
  },
  {
    name: "test-review",
    title: "Test and package review",
    description: "Independently verify audit, zip layout and Forever TOC rules before versioning.",
    arguments: [{ name: "runId", description: "Run id entering the test stage", required: true }],
  },
  {
    name: "release-checklist",
    title: "Release checklist",
    description: "Version, dry-run deploy, live confirmation and vault documentation in the right order.",
    arguments: [{ name: "runId", description: "Run id being released", required: true }],
  },
];

const FORMAT = (value) => JSON.stringify(value, null, 2);

async function runStateLine(runId) {
  if (!runId) return "";
  const { run } = await loadRun(runId);
  const state = summary(run);
  return `\nCurrent run state (from run.json, the source of truth):\n${FORMAT(state)}\n`;
}

async function readResource(uri) {
  if (uri === "waf://contract") {
    return {
      name: SERVER_INFO.name,
      version: SERVER_INFO.version,
      platform: FOREVER,
      rules: FOREVER_RULES,
      stages: STAGES,
      stageMeta: STAGE_META,
      resources: RESOURCES.map((item) => item.uri),
      tools: TOOLS.map((tool) => ({ name: tool.name, title: tool.title, annotations: tool.annotations })),
    };
  }
  if (uri === "waf://runs") return { runs: await listRuns() };
  const match = /^waf:\/\/runs\/([^/?#]+)$/.exec(uri);
  if (match) {
    const { run } = await loadRun(decodeURIComponent(match[1]));
    return summary(run);
  }
  throw new Error(`Unknown resource ${uri}`);
}

async function buildPrompt(name, args) {
  const prompt = PROMPTS.find((item) => item.name === name);
  if (!prompt) throw new Error(`Unknown prompt ${name}`);
  for (const argument of prompt.arguments ?? []) {
    if (argument.required && !String(args[argument.name] ?? "").trim()) {
      throw new Error(`Missing required prompt argument "${argument.name}" for ${name}`);
    }
  }
  const state = await runStateLine(args.runId);
  const texts = {
    "research-review": [
      `Idea: ${args.idea ?? "(not provided)"}`,
      "Before any implementation: call waf_check_duplicate with the idea and its must-have features. Treat coverage=partial as inconclusive, not as proof of uniqueness, and name the missing source (for example CURSEFORGE_API_KEY).",
      "If duplicateRisk is high, recommend using, extending or forking the existing addon and do not call waf_develop. Only waf_init_run + waf_research after a low risk, and report every gate from run.json rather than claiming the stage passed.",
      "Never pass allowPartial silently: list both options (obtain the key or accept partial at the user's explicit choice).",
    ].join("\n"),
    "analysis-review": [
      "Read waf_run_status and the analysis.json artifact, then judge the decision: adopt / extend / fork / build.",
      "Require evidence per candidate: supportsForever, Forever evidence (Interface 16001), download signal, last update and licence. A forced build is valid only with a concrete reason recorded via waf_analyze {forceBuild:true, reason}.",
      "If an existing addon covers the idea, keep the pipeline blocked and say what to reuse instead. Do not summarize a failed gate as success.",
    ].join("\n"),
    "test-review": [
      "Independently run waf_audit and waf_test. Do not trust another agent's prose: quote the gate ids from waf_run_status.",
      "A passing zip has exactly one top-level folder, a main .toc with ## Interface: 16001 and no missing declared files. Lua must parse as 5.1 and XML must be well-formed.",
      "Report every error with file and line, plus whether audit ran in addon-auditor or fallback mode. If a gate is wrong, fix the gate and its test rather than bypassing it.",
    ].join("\n"),
    "release-checklist": [
      "Order: waf_version_stage -> waf_deploy_stage (dry-run) -> waf_verify -> waf_document.",
      "Live publishing is never automatic: waf_deploy_stage / waf_publish_curseforge need explicit human confirmation and confirmLive=true. The first CurseForge upload for a project is manual (--first-upload-manual, then --manual-upload-confirmed).",
      "Verify the released zip exists, contains Interface 16001 and is installable before documenting. The vault note must link release <-> run <-> errors <-> diagnostics <-> addon, and links_resolve must pass.",
    ].join("\n"),
  };
  return {
    description: prompt.description,
    messages: [{ role: "user", content: { type: "text", text: `${texts[name]}${state}` } }],
  };
}

function text(value) {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function fail(message) {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

function asString(value, fallback) {
  return typeof value === "string" && value.length ? value : fallback;
}

function flagsFrom(args) {
  const flags = {};
  for (const [key, value] of Object.entries(args.flags ?? {})) {
    flags[key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)] = value;
  }
  if (flags.live) flags.live = true;
  return flags;
}

export async function handle(name, args = {}) {
  const tool = TOOLS.find((item) => item.name === name);
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  assertArguments(tool, args);
  if (name === "wow_forever_platform") {
    return { platform: FOREVER, rules: FOREVER_RULES, stages: STAGES, stageMeta: STAGE_META, root: ROOT };
  }
  if (name === "waf_init_run") {
    const slug = asString(args.slug, slugify(args.name ?? "addon"));
    const addonName = asString(args.addonName, (args.name ?? slug).replace(/[^A-Za-z0-9_]/g, ""));
    const created = await newRun({
      name: asString(args.name, slug),
      slug,
      description: args.description,
      goal: args.description,
      mustHave: Array.isArray(args.mustHave) ? args.mustHave : [],
      niceToHave: Array.isArray(args.niceToHave) ? args.niceToHave : [],
      addonDir: path.join("addons", addonName),
      version: asString(args.version, "0.1.0"),
      curseProjectId: args.curseProjectId ?? null,
      repo: args.repo ?? null,
    });
    created.run.addon.name = addonName;
    await saveRun(created.run, created.dir);
    const gates = [
      { id: "name", ok: /^[A-Za-z][A-Za-z0-9_]*$/.test(addonName), detail: addonName },
      { id: "feature_spec", ok: String(created.run.featureSpec.description).length >= 10, detail: created.run.featureSpec.description },
      { id: "must_have", ok: (created.run.featureSpec.mustHave ?? []).length > 0, detail: `${created.run.featureSpec.mustHave.length} criteria` },
    ];
    const { run } = await finishStage(created.run.id, "intake", {
      status: gates.every((item) => item.ok) ? "passed" : "failed",
      gates,
      notes: "Intake via MCP",
    });
    return { id: run.id, dir: created.dir, addonDir: run.addon.dir, gates, summary: summary(run) };
  }
  if (name === "waf_list_runs") return { runs: await listRuns() };
  if (name === "waf_run_status") {
    const { run } = await loadRun(args.id);
    return summary(run);
  }
  if (name === "waf_next_step") {
    const { run } = await loadRun(args.id);
    const next = STAGES.find((stage) => !["passed", "skipped"].includes(run.stages[stage]?.status));
    return next ? { stage: next, meta: STAGE_META[next], command: `waf ${next} ${run.id}` } : { stage: null, done: true };
  }
  if (name === "waf_agent_route") {
    const config = loadAgentModels(ROOT);
    const advisory = {
      advisory: true,
      advisoryNote: ADVISORY_NOTE,
    };
    if (args.role === undefined) {
      return {
        ...advisory,
        matrix: agentModelMatrix(config),
        roles: AGENT_ROLES.map((role) => resolveAgentRoute(config, role)),
        hint: "Pass escalate=true to get the declared cloud fallback for a role.",
      };
    }
    const options = { escalate: args.escalate === true };
    return {
      ...advisory,
      role: args.role,
      route: resolveAgentRoute(config, args.role, options),
      spawnArgs: spawnArgs(config, args.role, options),
    };
  }
  if (name === "waf_skills_check") {
    return checkSkills({ dest: args.dest ? path.resolve(args.dest) : undefined });
  }
  if (name === "waf_validate") {
    const target = path.resolve(args.dir);
    const validation = await parseAddonDir(target, { profile: "forever" });
    const lua = await lintLuaDir(target);
    const xml = await validateXmlDir(target);
    return {
      ok: validation.ok && lua.ok && xml.ok,
      dir: target,
      toc: validation.main?.fileName ?? null,
      interface: validation.interfaceNumbers,
      errors: [...validation.errors, ...lua.errors, ...xml.errors],
      warnings: [...(validation.warnings ?? []), ...(lua.warnings ?? []), ...(xml.warnings ?? [])],
    };
  }
  if (name === "waf_audit") return auditAddon(path.resolve(args.dir));
  if (name === "waf_package") {
    const dir = assertWritablePath(args.dir, "dir");
    const outDir = args.outDir ? assertWritablePath(args.outDir, "outDir") : undefined;
    const report = await packageAddon(dir, { outDir, version: args.version });
    return {
      ok: report.ok,
      zipPath: report.zipPath,
      zipName: report.zipName,
      sha256: report.sha256,
      size: report.size,
      folderName: report.folderName,
      version: report.version,
      files: report.files.length,
    };
  }
  if (name === "waf_bump_version") {
    const target = assertWritablePath(args.dir, "dir");
    const validation = await parseAddonDir(target, { profile: "forever" });
    const current = validation.meta?.version ?? "0.0.0";
    const next = asString(args.set, args.set ? String(args.set) : bumpSemver(current, args.bump ?? "patch"));
    const toc = await setVersionInTocs(target, next);
    const changelog = await prependChangelog(target, next, args.notes ?? "");
    return { ok: toc.changed.length > 0 || toc.alreadyCurrent === true, from: current, to: next, tocFiles: toc.changed, changelog: changelog.file };
  }
  if (name === "waf_version_stage") {
    return runStage(args.id, "version", { bump: args.bump, set: args.set, tag: args.tag, notes: args.notes });
  }
  if (name === "waf_publish_github") {
    return publishRepo(path.resolve(args.dir), {
      owner: args.owner,
      name: args.name,
      description: args.description,
      private: Boolean(args.private),
      dryRun: args.dryRun !== false,
      token: process.env.GITHUB_TOKEN,
    });
  }
  if (name === "waf_publish_curseforge") {
    const live = args.dryRun === false;
    if (live && args.confirmLive !== true) throw new Error("Live CurseForge upload requires confirmLive=true");
    const options = {
      projectId: args.projectId,
      zipPath: path.resolve(args.zipPath),
      changelog: args.changelog ?? "",
      displayName: args.displayName,
      releaseType: args.releaseType ?? "release",
      token: process.env.CF_API_TOKEN ?? process.env.CURSEFORGE_API_KEY,
    };
    return live ? uploadFile(options) : uploadDryRun({ ...options, token: options.token });
  }
  if (name === "waf_deploy_stage") {
    const live = args.live === true;
    if (live && args.confirmLive !== true) throw new Error("Live deploy requires confirmLive=true");
    return runStage(args.id, "deploy", {
      owner: args.owner,
      repo: args.repo,
      "curse-id": args.curseId,
      tag: args.tag,
      live,
      "first-upload-manual": Boolean(args.firstUploadManual),
      "manual-upload-confirmed": Boolean(args.manualUploadConfirmed),
    });
  }
  if (name === "waf_verify") return runStage(args.id, "verify", {});
  if (name === "waf_document") {
    const vault = args.vault ? assertWritablePath(args.vault, "vault") : undefined;
    return runStage(args.id, "document", { vault });
  }
  if (name === "waf_search_docs") {
    const results = await searchKnowledge(args.query, { limit: args.limit, vaultDir: args.vault });
    return { query: args.query, results };
  }
  if (name === "waf_research") {
    return runStage(args.id, "research", {
      query: args.query,
      "allow-empty": Boolean(args.allowEmpty),
      "allow-partial": Boolean(args.allowPartial),
    });
  }
  if (name === "waf_check_duplicate") {
    const requirement = {
      name: args.name,
      description: args.description ?? "",
      mustHave: Array.isArray(args.mustHave) ? args.mustHave : [],
    };
    const research = await researchExistingAddons(requirement, {
      query: args.query,
      maxPages: Number(args.maxPages ?? 6),
    });
    return {
      name: args.name,
      duplicateRisk: research.duplicateRisk,
      stopRecommended: research.stopRecommended,
      coverage: research.coverage,
      terms: research.terms,
      queries: research.queries,
      closest: research.closest,
      top: research.candidates.slice(0, 5).map((item) => ({
        name: item.name,
        url: item.url,
        source: item.source,
        supportsForever: item.supportsForever,
        score: item.score,
        risk: item.relevance?.risk ?? "low",
      })),
      recommendation: research.stopRecommended
        ? `STOP: ${research.closest?.[0]?.name ?? "an existing addon"} looks like this idea. Use it, open a PR, or fork it instead of building a duplicate.`
        : research.coverage === "partial"
          ? `No close match found in the covered sources, but these sources were unavailable: ${research.sources
              .filter((source) => !source.ok)
              .map((source) => source.source)
              .filter((value, index, all) => all.indexOf(value) === index)
              .join(", ")}. This is not proof of uniqueness: check them manually before building.`
          : "No close match found. Building looks justified.",
      sources: research.sources,
    };
  }
  if (name === "waf_analyze") {
    return runStage(args.id, "analysis", {
      build: Boolean(args.forceBuild),
      reason: args.reason,
    });
  }
  if (name === "waf_develop") {
    return runStage(args.id, "develop", {
      source: args.source,
      force: Boolean(args.force),
      "git-init": args.gitInit !== false,
      author: args.author,
    });
  }
  if (name === "waf_test") return runStage(args.id, "test", { strict: Boolean(args.strict) });
  if (name === "waf_run_stage") {
    if (!["research", "analysis", "develop", "test", "version", "deploy", "verify", "document"].includes(args.stage)) {
      throw new Error(`Stage not allowed: ${args.stage}`);
    }
    if (args.stage === "deploy" && args.flags?.live && args.flags?.confirmLive !== true) {
      throw new Error("Live deploy requires flags.confirmLive=true");
    }
    if (args.flags?.vault) assertWritablePath(args.flags.vault, "flags.vault");
    if (args.flags?.outDir) assertWritablePath(args.flags.outDir, "flags.outDir");
    return runStage(args.id, args.stage, flagsFrom(args));
  }
}

export function createServer() {
  const server = new Server(SERVER_INFO, {
    capabilities: { tools: {}, resources: {}, prompts: {} },
    instructions: INSTRUCTIONS,
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      const result = await handle(name, args ?? {});
      const isError = result?.ok === false;
      return { content: [{ type: "text", text: text(result) }], ...(isError ? { isError: true } : {}) };
    } catch (error) {
      return fail(error.message);
    }
  });
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: RESOURCES }));
  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({ resourceTemplates: RESOURCE_TEMPLATES }));
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params.uri;
    try {
      return { contents: [{ uri, mimeType: "application/json", text: text(await readResource(uri)) }] };
    } catch (error) {
      throw new McpError(ErrorCode.InvalidParams, `Cannot read ${uri}: ${error.message}`);
    }
  });
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: PROMPTS }));
  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    try {
      return await buildPrompt(request.params.name, request.params.arguments ?? {});
    } catch (error) {
      throw new McpError(ErrorCode.InvalidParams, error.message);
    }
  });
  return server;
}

async function main() {
  loadEnv();
  const server = createServer();
  await server.connect(new StdioServerTransport());
  process.stderr.write(`wow-addon-factory MCP server ready (${TOOLS.length} tools, ${RESOURCES.length} resources, ${PROMPTS.length} prompts)\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  main().catch((error) => {
    process.stderr.write(`wow-addon-factory MCP failed: ${error.stack ?? error.message}\n`);
    process.exit(1);
  });
}
