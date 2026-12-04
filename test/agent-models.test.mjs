import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_ROLES,
  agentModelMatrix,
  checkLocalModels,
  loadAgentModels,
  resolveAgentRoute,
  spawnArgs,
  validateAgentModels,
} from "../core/agent-models.mjs";

const config = loadAgentModels();

test("registry routes every agent role to an executable provider/model", () => {
  for (const role of AGENT_ROLES) {
    const route = resolveAgentRoute(config, role);
    assert.ok(route.provider.length > 0, `${role} provider`);
    assert.ok(route.model.length > 0, `${role} model`);
    assert.ok(route.contextWindow > 0, `${role} context`);
    assert.equal(route.escalated, false);
  }
});

test("orchestrator and analyst stay on the long-context cloud route", () => {
  const orchestrator = resolveAgentRoute(config, "orchestrator");
  assert.equal(orchestrator.provider, "deepseek-official");
  assert.equal(orchestrator.model, "deepseek-flash");
  const analyst = resolveAgentRoute(config, "analyst");
  assert.equal(analyst.provider, "deepseek-official");
  assert.equal(analyst.model, "deepseek-flash");
});

test("mechanical roles run on local Ollama routes", () => {
  assert.deepEqual(spawnArgs(config, "developer"), {
    provider: "ollama",
    model: "waf-qwen2.5-coder-14b",
  });
  assert.deepEqual(spawnArgs(config, "tester"), {
    provider: "ollama",
    model: "waf-qwen3-8b",
    reasoning_effort: "medium",
  });
  assert.equal(resolveAgentRoute(config, "researcher").kind, "local");
});

test("escalation resolves to the declared fallback route", () => {
  const escalated = resolveAgentRoute(config, "developer", { escalate: true });
  assert.equal(escalated.provider, "deepseek-official");
  assert.equal(escalated.model, "deepseek-flash");
  assert.equal(escalated.escalated, true);
  assert.deepEqual(spawnArgs(config, "developer", { escalate: true }), {
    provider: "deepseek-official",
    model: "deepseek-flash",
    reasoning_effort: "low",
  });
});

test("unknown roles are rejected", () => {
  assert.throws(() => resolveAgentRoute(config, "intern"), /unknown agent role "intern"/);
});

test("validation rejects duplicate routes, unknown models and empty rationale", () => {
  const duplicate = structuredClone(config);
  duplicate.models["gpt-oss-copy"] = { ...duplicate.models["gpt-oss-20b"] };
  assert.throws(() => validateAgentModels(duplicate), /share the route/);

  const unknown = structuredClone(config);
  unknown.agents.tester.model = "nonexistent";
  assert.throws(() => validateAgentModels(unknown), /tester" must name a model/);

  const noWhy = structuredClone(config);
  noWhy.agents.deployer.why = "   ";
  assert.throws(() => validateAgentModels(noWhy), /deployer" needs a non-empty why/);

  const badKind = structuredClone(config);
  badKind.models["qwen3-8b"].kind = "remote";
  assert.throws(() => validateAgentModels(badKind), /kind must be local or cloud/);
});

test("validation keeps declared reasoning efforts honest", () => {
  const unsupported = structuredClone(config);
  unsupported.agents.developer.reasoningEffort = "medium";
  assert.throws(() => validateAgentModels(unsupported), /developer" model "qwen2.5-coder-14b" is non-reasoning/);

  const missingFallbackEffort = structuredClone(config);
  delete missingFallbackEffort.agents.tester.fallbackReasoningEffort;
  assert.throws(() => validateAgentModels(missingFallbackEffort), /tester" fallbackReasoningEffort/);

  const coderEscalation = structuredClone(config);
  coderEscalation.agents.developer.fallbackReasoningEffort = "medium";
  assert.throws(() => validateAgentModels(coderEscalation), /developer" fallbackReasoningEffort/);
});

test("local model check reports missing tags and unused installs", () => {
  const report = checkLocalModels(config, ["waf-qwen3-8b:latest", "llama3:8b"]);
  assert.deepEqual(report.missing.map((entry) => entry.model), [
    "waf-gpt-oss-20b",
    "waf-qwen3-14b",
    "waf-qwen2.5-coder-14b",
  ]);
  assert.deepEqual(report.unused, ["llama3:8b"]);
});

test("matrix renders one row per role", () => {
  const lines = agentModelMatrix(config).split("\n");
  assert.equal(lines.length, AGENT_ROLES.length + 2);
  assert.match(lines[2], /orchestrator/);
});

test("MCP exposes routing as a tool and resolves roles on demand", async () => {
  const { TOOLS, handle } = await import("../mcp-server/server.mjs");
  assert.equal(TOOLS.length, 24);
  assert.ok(TOOLS.find((entry) => entry.name === "waf_check_duplicate"), "duplicate preflight is registered");
  const tool = TOOLS.find((entry) => entry.name === "waf_agent_route");
  assert.ok(tool, "waf_agent_route is registered");
  assert.deepEqual(tool.inputSchema.required ?? [], []);
  assert.ok(TOOLS.find((entry) => entry.name === "waf_document"), "waf_document is registered");
  assert.ok(TOOLS.find((entry) => entry.name === "waf_search_docs"), "waf_search_docs is registered");

  const route = await handle("waf_agent_route", { role: "tester" });
  assert.equal(route.role, "tester");
  assert.equal(route.advisory, true);
  assert.match(route.advisoryNote, /never spawns agents/);
  assert.deepEqual(route.spawnArgs, { provider: "ollama", model: "waf-qwen3-8b", reasoning_effort: "medium" });

  const escalated = await handle("waf_agent_route", { role: "tester", escalate: true });
  assert.equal(escalated.spawnArgs.model, "waf-gpt-oss-20b");
  assert.equal(escalated.route.escalated, true);

  const all = await handle("waf_agent_route", {});
  assert.match(all.matrix, /\| researcher \|/);
  assert.equal(all.advisory, true);
  assert.equal(all.roles.length, AGENT_ROLES.length);

  await assert.rejects(() => handle("waf_agent_route", { role: "intern" }), /unknown agent role "intern"/);
});
