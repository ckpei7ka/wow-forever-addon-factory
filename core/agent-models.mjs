/**
 * Per-agent model routing.
 *
 * `config/agent-models.json` is the single source of truth: which LLM route
 * every factory role must use, why, and what it falls back to. This module
 * validates that registry, resolves a role to an executable route, and turns it
 * into the exact arguments a DSH `subagent` call or an AgentTeams member needs
 * (`provider`, `model`, `reasoning_effort`).
 *
 * The registry does not spawn anything by itself. DSH only authorizes an
 * explicitly selected child route when the Session carries a model-selection
 * policy that lists it, so the profile must allow-list the same routes; see
 * docs/model-routing.md.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

/** Roles every registry must route. */
export const AGENT_ROLES = Object.freeze([
  "orchestrator",
  "researcher",
  "analyst",
  "developer",
  "tester",
  "release-manager",
  "deployer",
  "documentarian",
]);

/** Model kinds that decide whether a route needs a local runtime check. */
const MODEL_KINDS = new Set(["local", "cloud"]);

/** Default registry location relative to the project root. */
export const DEFAULT_CONFIG_PATH = path.join("config", "agent-models.json");

/**
 * Read and validate the routing registry.
 * @param {string} [root] project root; defaults to this module's parent.
 * @returns {object} validated registry.
 */
export function loadAgentModels(root = path.resolve(import.meta.dirname, "..")) {
  const file = path.join(root, DEFAULT_CONFIG_PATH);
  const raw = readFileSync(file, "utf8");
  let config;
  try {
    config = JSON.parse(raw);
  } catch (error) {
    throw new Error(`agent-models.json is not valid JSON: ${error.message}`);
  }
  validateAgentModels(config);
  return config;
}

/**
 * Validate a registry object in place.
 * @param {unknown} config candidate registry.
 * @returns {object} the same object, narrowed.
 */
export function validateAgentModels(config) {
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    throw new Error("agent models config must be an object");
  }
  if (config.version !== 1) throw new Error("agent models config version must be 1");
  if (typeof config.models !== "object" || config.models === null) {
    throw new Error("agent models config needs a models object");
  }
  if (typeof config.agents !== "object" || config.agents === null) {
    throw new Error("agent models config needs an agents object");
  }

  const routes = new Set();
  for (const [key, model] of Object.entries(config.models)) {
    if (typeof model !== "object" || model === null) throw new Error(`model "${key}" must be an object`);
    for (const field of ["provider", "model", "kind"]) {
      if (typeof model[field] !== "string" || model[field].length === 0) {
        throw new Error(`model "${key}" needs a non-empty ${field}`);
      }
    }
    if (!MODEL_KINDS.has(model.kind)) {
      throw new Error(`model "${key}" kind must be local or cloud, got "${model.kind}"`);
    }
    for (const field of ["contextWindow", "maxTokens"]) {
      if (!Number.isInteger(model[field]) || model[field] <= 0) {
        throw new Error(`model "${key}" needs a positive integer ${field}`);
      }
    }
    if (model.reasoningEfforts !== null) {
      if (!Array.isArray(model.reasoningEfforts) || model.reasoningEfforts.length === 0) {
        throw new Error(`model "${key}" reasoningEfforts must be null (non-reasoning) or a non-empty array`);
      }
      for (const effort of model.reasoningEfforts) {
        if (typeof effort !== "string" || effort.length === 0) {
          throw new Error(`model "${key}" reasoningEfforts must be non-empty strings`);
        }
      }
      if (new Set(model.reasoningEfforts).size !== model.reasoningEfforts.length) {
        throw new Error(`model "${key}" reasoningEfforts contains a duplicate`);
      }
    }
    const route = `${model.provider}/${model.model}`;
    if (routes.has(route)) throw new Error(`two models share the route "${route}"`);
    routes.add(route);
  }

  const agents = config.agents;
  for (const role of AGENT_ROLES) {
    const agent = agents[role];
    if (typeof agent !== "object" || agent === null) throw new Error(`registry has no route for role "${role}"`);
    if (typeof agent.model !== "string" || !(agent.model in config.models)) {
      throw new Error(`role "${role}" must name a model defined in models`);
    }
    if (typeof agent.why !== "string" || agent.why.trim().length === 0) {
      throw new Error(`role "${role}" needs a non-empty why`);
    }
    const primaryEfforts = config.models[agent.model].reasoningEfforts;
    if (primaryEfforts === null) {
      if (agent.reasoningEffort !== null && agent.reasoningEffort !== undefined) {
        throw new Error(`role "${role}" model "${agent.model}" is non-reasoning; reasoningEffort must be null or omitted`);
      }
    } else {
      if (typeof agent.reasoningEffort !== "string" || agent.reasoningEffort.length === 0) {
        throw new Error(`role "${role}" needs a non-empty reasoningEffort`);
      }
      if (!primaryEfforts.includes(agent.reasoningEffort)) {
        throw new Error(`role "${role}" reasoningEffort "${agent.reasoningEffort}" is not offered by model "${agent.model}" (${primaryEfforts.join(", ")})`);
      }
    }
    if (agent.fallback !== null && agent.fallback !== undefined) {
      if (typeof agent.fallback !== "string" || !(agent.fallback in config.models)) {
        throw new Error(`role "${role}" fallback must be null or a model defined in models`);
      }
      const fallback = config.models[agent.fallback];
      const fallbackEfforts = fallback.reasoningEfforts;
      if (fallbackEfforts === null) {
        if (agent.fallbackReasoningEffort !== null && agent.fallbackReasoningEffort !== undefined) {
          throw new Error(`role "${role}" fallback model "${agent.fallback}" is non-reasoning; fallbackReasoningEffort must be null or omitted`);
        }
      } else if (typeof agent.fallbackReasoningEffort !== "string" || !fallbackEfforts.includes(agent.fallbackReasoningEffort)) {
        throw new Error(`role "${role}" fallbackReasoningEffort must be one of ${fallbackEfforts.join(", ")} for model "${agent.fallback}"`);
      }
      const primary = config.models[agent.model];
      if (primary.provider === fallback.provider && primary.model === fallback.model) {
        throw new Error(`role "${role}" fallback repeats its primary route`);
      }
    } else if (agent.fallbackReasoningEffort !== undefined) {
      throw new Error(`role "${role}" sets fallbackReasoningEffort without a fallback`);
    }
  }

  for (const role of Object.keys(agents)) {
    if (!AGENT_ROLES.includes(role)) throw new Error(`registry names unknown role "${role}"`);
  }
  return config;
}

/**
 * Resolve one role to the primary or fallback executable route.
 * @param {object} config validated registry.
 * @param {string} role factory role.
 * @param {{escalate?: boolean}} [options] escalate picks the fallback route.
 * @returns {{role: string, provider: string, model: string, reasoningEffort?: string, contextWindow: number, maxTokens: number, kind: string, escalated: boolean}}
 */
export function resolveAgentRoute(config, role, options = {}) {
  const agent = config.agents[role];
  if (agent === undefined) throw new Error(`unknown agent role "${role}"`);
  const escalated = options.escalate === true && Boolean(agent.fallback);
  const chosen = escalated ? agent.fallback : agent.model;
  const model = config.models[chosen];
  const reasoningEffort = model.reasoningEfforts === null
    ? undefined
    : escalated ? agent.fallbackReasoningEffort ?? agent.reasoningEffort : agent.reasoningEffort;
  return {
    role,
    provider: model.provider,
    model: model.model,
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    kind: model.kind,
    escalated,
  };
}

/**
 * Build the route fields a DSH `subagent` tool call or AgentTeams member takes.
 * @param {object} config validated registry.
 * @param {string} role factory role.
 * @param {{escalate?: boolean}} [options] escalate picks the fallback route.
 * @returns {{provider: string, model: string, reasoning_effort?: string}}
 */
export function spawnArgs(config, role, options = {}) {
  const route = resolveAgentRoute(config, role, options);
  return {
    provider: route.provider,
    model: route.model,
    ...(route.reasoningEffort === undefined ? {} : { reasoning_effort: route.reasoningEffort }),
  };
}

/**
 * Compare local models in the registry with the tags the local runtime serves.
 * @param {object} config validated registry.
 * @param {string[]} installed installed model tags.
 * @returns {{installed: string[], missing: {key: string, model: string}[], unused: string[]}}
 */
export function checkLocalModels(config, installed) {
  // Ollama reports derived tags as `name:latest`; the registry stores the bare name.
  const normalize = (tag) => tag.replace(/:latest$/, "");
  const available = new Set(installed.map(normalize));
  const wanted = Object.entries(config.models).filter(([, model]) => model.kind === "local");
  const missing = wanted
    .filter(([, model]) => !available.has(normalize(model.model)))
    .map(([key, model]) => ({ key, model: model.model }));
  const used = new Set(wanted.map(([, model]) => normalize(model.model)));
  return {
    installed,
    missing,
    unused: installed.filter((tag) => !used.has(normalize(tag))).sort(),
  };
}

/**
 * Render the registry as a Markdown table for docs.
 * @param {object} config validated registry.
 * @returns {string} Markdown table.
 */
export function agentModelMatrix(config) {
  const rows = AGENT_ROLES.map((role) => {
    const agent = config.agents[role];
    const model = config.models[agent.model];
    const fallback = agent.fallback === null || agent.fallback === undefined
      ? "—"
      : `\`${config.models[agent.fallback].model}\``;
    return `| ${role} | \`${model.model}\` (${model.kind}) | ${model.provider} | ${agent.reasoningEffort ?? "—"} | ${(model.contextWindow / 1024).toFixed(0)}K | ${fallback} |`;
  });
  return [
    "| Роль | Модель | Provider | Effort | Context | Fallback |",
    "|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}

/**
 * Fetch the locally installed model tags from an Ollama server.
 * @param {string} baseURL server root, without `/v1`.
 * @returns {Promise<string[]>} installed tags.
 */
export async function fetchOllamaTags(baseURL = "http://127.0.0.1:11434") {
  const response = await fetch(`${baseURL.replace(/\/+$/, "")}/api/tags`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`ollama /api/tags responded ${response.status}`);
  const body = await response.json();
  return (body.models ?? []).map((model) => model.name);
}

/**
 * Command-line entry point: `list`, `route <role>`, `spawn-args <role>`, `check`, `matrix`.
 * @param {string[]} argv process arguments after the script name.
 * @returns {Promise<number>} exit code.
 */
export async function main(argv = process.argv.slice(2)) {
  const [command = "list", argument] = argv;
  const config = loadAgentModels();
  const json = argv.includes("--json");
  try {
    if (command === "list") {
      for (const role of AGENT_ROLES) {
        const agent = config.agents[role];
        const model = config.models[agent.model];
        const fallback = agent.fallback ? ` -> ${config.models[agent.fallback].model}` : "";
        console.log(`${role.padEnd(15)} ${model.kind.padEnd(5)} ${model.provider}/${model.model}${fallback}`);
      }
      return 0;
    }
    if (command === "matrix") {
      console.log(agentModelMatrix(config));
      return 0;
    }
    if (command === "route") {
      if (!argument) throw new Error("route needs a role");
      const route = resolveAgentRoute(config, argument, { escalate: argv.includes("--escalate") });
      console.log(JSON.stringify(route, null, 2));
      return 0;
    }
    if (command === "spawn-args") {
      if (!argument) throw new Error("spawn-args needs a role");
      console.log(JSON.stringify(spawnArgs(config, argument, { escalate: argv.includes("--escalate") })));
      return 0;
    }
    if (command === "check") {
      if (argv.includes("--ollama")) {
        const tags = await fetchOllamaTags();
        const report = checkLocalModels(config, tags);
        if (json) console.log(JSON.stringify(report, null, 2));
        else {
          console.log(`installed local models: ${report.installed.length}`);
          for (const model of report.missing) console.log(`MISSING ${model.key}: ollama tag "${model.model}" is not installed`);
        }
        return report.missing.length === 0 ? 0 : 1;
      }
      validateAgentModels(config);
      console.log(`registry ok: ${AGENT_ROLES.length} roles, ${Object.keys(config.models).length} models`);
      return 0;
    }
    throw new Error(`unknown command "${command}"`);
  } catch (error) {
    console.error(`agent-models: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  process.exitCode = await main();
}
