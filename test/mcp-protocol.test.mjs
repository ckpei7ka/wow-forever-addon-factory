import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  PROMPTS,
  RESOURCES,
  RESOURCE_TEMPLATES,
  TOOLS,
  createServer,
} from "../mcp-server/server.mjs";

let server;
let client;

before(async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  server = createServer();
  await server.connect(serverTransport);
  client = new Client({ name: "waf-test", version: "1.0.0" });
  await client.connect(clientTransport);
});

after(async () => {
  await client.close();
  await server.close();
});

function jsonOf(result) {
  return JSON.parse(result.contents[0].text);
}

test("tools advertise titles and non-destructive annotations", async () => {
  const destructive = new Set(["waf_publish_github", "waf_publish_curseforge", "waf_deploy_stage"]);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), TOOLS.map((tool) => tool.name).sort());
  for (const tool of tools) {
    assert.ok(tool.title, `${tool.name} has no title`);
    assert.ok(tool.description, `${tool.name} has no description`);
    assert.equal(typeof tool.annotations?.readOnlyHint, "boolean", `${tool.name} readOnlyHint`);
    assert.equal(tool.annotations.destructiveHint, destructive.has(tool.name), `${tool.name} destructiveHint`);
  }
});

test("resources list the contract and the run collection", async () => {
  const { resources } = await client.listResources();
  assert.deepEqual(resources.map((item) => item.uri).sort(), RESOURCES.map((item) => item.uri).sort());
  for (const resource of resources) {
    assert.equal(resource.mimeType, "application/json");
    assert.ok(resource.title && resource.description);
  }
});

test("contract resource carries platform, stages and tool surface", async () => {
  const contract = jsonOf(await client.readResource({ uri: "waf://contract" }));
  assert.equal(contract.platform.clientVersion, "1.60.1");
  assert.equal(contract.platform.interface, 16001);
  assert.equal(contract.stages.length, 9);
  assert.equal(contract.tools.length, TOOLS.length);
  assert.deepEqual(contract.resources.sort(), RESOURCES.map((item) => item.uri).sort());
});

test("runs resource lists runs, template reads one run", async () => {
  const { runs } = jsonOf(await client.readResource({ uri: "waf://runs" }));
  assert.ok(Array.isArray(runs), "runs must be an array");
  const { resourceTemplates } = await client.listResourceTemplates();
  assert.deepEqual(resourceTemplates, RESOURCE_TEMPLATES);
  if (!runs.length) return;
  const one = jsonOf(await client.readResource({ uri: `waf://runs/${runs[0].id}` }));
  assert.equal(one.id, runs[0].id);
  assert.ok(one.stages, "run summary must expose stage states");
});

test("unknown resources are rejected, not silently answered", async () => {
  await assert.rejects(client.readResource({ uri: "waf://missing" }), /Cannot read waf:\/\/missing/);
});

test("prompts are listed with their arguments", async () => {
  const { prompts } = await client.listPrompts();
  assert.deepEqual(prompts.map((item) => item.name).sort(), PROMPTS.map((item) => item.name).sort());
  for (const prompt of prompts) {
    assert.ok(prompt.description);
    assert.ok(prompt.arguments.length, `${prompt.name} has no arguments`);
  }
});

test("research prompt drives duplicate checking before building", async () => {
  const result = await client.getPrompt({
    name: "research-review",
    arguments: { idea: "A raid cooldown tracker" },
  });
  assert.equal(result.messages[0].role, "user");
  const text = result.messages[0].content.text;
  assert.match(text, /waf_check_duplicate/);
  assert.match(text, /coverage=partial/);
  assert.match(text, /CURSEFORGE_API_KEY/);
  assert.doesNotMatch(text, /Current run state/);
});

test("prompts include live run state when a run id is given", async () => {
  const { runs } = jsonOf(await client.readResource({ uri: "waf://runs" }));
  if (!runs.length) return;
  const result = await client.getPrompt({
    name: "test-review",
    arguments: { runId: runs[0].id },
  });
  const text = result.messages[0].content.text;
  assert.match(text, /waf_audit and waf_test/);
  assert.match(text, /Current run state/);
  assert.match(text, new RegExp(runs[0].id));
});

test("required prompt arguments and unknown runs fail loudly", async () => {
  await assert.rejects(client.getPrompt({ name: "test-review", arguments: {} }), /Missing required prompt argument "runId"/);
  await assert.rejects(client.getPrompt({ name: "research-review" }), /Missing required prompt argument "idea"/);
  await assert.rejects(
    client.getPrompt({ name: "test-review", arguments: { runId: "no-such-run-xyz" } }),
    /Run not found/,
  );
  await assert.rejects(client.getPrompt({ name: "no-such-prompt", arguments: {} }), /Unknown prompt/);
});
