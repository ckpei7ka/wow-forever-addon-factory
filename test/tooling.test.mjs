import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { validateArguments } from "../core/mcp-validation.mjs";
import { allowedRoots, assertWritablePath, isInside } from "../core/safety.mjs";
import { checkSkills, installSkills, validateSkills } from "../core/skills.mjs";
import { ROOT, writeText } from "../core/util.mjs";
import { checkDocs } from "../pipeline/docs.mjs";
import { handle, SERVER_INFO, TOOLS } from "../mcp-server/server.mjs";

const SCRATCH = path.join(ROOT, ".tmp", "test-tooling");

async function scratch(name) {
  const dir = path.join(SCRATCH, name);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

function tool(name) {
  return TOOLS.find((item) => item.name === name);
}

test("validation rejects a missing required argument", () => {
  const result = validateArguments(tool("waf_run_status"), {});
  assert.equal(result.ok, false);
  assert.match(result.errors.join(" "), /`id` is required/);
});

test("validation rejects unknown arguments when the schema is closed", () => {
  const result = validateArguments(tool("waf_run_status"), { id: "x", typo: 1 });
  assert.equal(result.ok, false);
  assert.match(result.errors.join(" "), /unknown argument `typo`/);
});

test("validation rejects wrong primitive types and empty strings", () => {
  assert.equal(validateArguments(tool("waf_test"), { id: "", strict: "yes" }).ok, false);
  assert.equal(validateArguments(tool("waf_test"), { id: "run", strict: true }).ok, true);
});

test("validation honors enums and integer types", () => {
  assert.equal(validateArguments(tool("waf_version_stage"), { id: "run", bump: "huge" }).ok, false);
  assert.equal(validateArguments(tool("waf_deploy_stage"), { id: "run", live: true }).ok, true);
});

test("validation allows optional flags objects with additional properties", () => {
  assert.equal(validateArguments(tool("waf_run_stage"), { id: "run", stage: "test", flags: { strict: true } }).ok, true);
});

test("handle validates arguments before the stage starts", async () => {
  await assert.rejects(() => handle("waf_run_status", { nope: true }), /Invalid arguments for waf_run_status: unknown argument `nope`/);
  await assert.rejects(() => handle("waf_no_such_tool", {}), /Unknown tool/);
});

test("every tool declares a title, annotations and a closed schema", () => {
  const names = new Set();
  for (const item of TOOLS) {
    assert.ok(item.name, "tool name");
    assert.ok(!names.has(item.name), `duplicate tool ${item.name}`);
    names.add(item.name);
    assert.ok(item.title, `${item.name} title`);
    assert.ok(item.annotations, `${item.name} annotations`);
    for (const key of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
      assert.equal(typeof item.annotations[key], "boolean", `${item.name} ${key}`);
    }
    assert.equal(item.inputSchema.type, "object");
    for (const required of item.inputSchema.required ?? []) {
      assert.ok(item.inputSchema.properties?.[required], `${item.name} required ${required} has a schema`);
    }
  }
  assert.equal(TOOLS.length, 24);
});

test("server version equals package.json version", async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(SERVER_INFO.version, pkg.version);
  assert.equal(SERVER_INFO.name, "wow-addon-factory");
});

test("path guard keeps writes inside the workspace and honors WAF_ALLOWED_ROOTS", () => {
  const roots = allowedRoots({ WAF_ALLOWED_ROOTS: "" });
  assert.ok(roots.some((root) => isInside(root, ROOT)));
  assert.ok(assertWritablePath(path.join(ROOT, "addons"), "dir").startsWith(ROOT));
  const outside = path.join(path.parse(ROOT).root, "waf-outside-root");
  assert.throws(() => assertWritablePath(outside, "dir"), /escapes the allowed roots/);
  assert.equal(assertWritablePath(path.join(ROOT, ".tmp", "allowed-elsewhere"), "dir").startsWith(ROOT), true);
});

test("skill source validates: names, descriptions and bodies", async () => {
  const report = await validateSkills();
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  assert.equal(report.skills.length, 7);
  for (const skill of report.skills) {
    assert.ok(skill.descriptionLength >= 80, `${skill.name} description is long enough`);
    assert.ok(skill.bodyLength > 0, `${skill.name} has a body`);
    assert.ok(skill.files >= 2, `${skill.name} ships references`);
  }
});

test("checkSkills reports every source skill as missing against an empty destination", async () => {
  const dest = await scratch("empty-dest");
  const report = await checkSkills({ dest });
  assert.equal(report.ok, false);
  assert.equal(report.missing.length, 7);
  assert.deepEqual(report.drifted, []);
});

test("install copies a skill, detects drift and repairs it with force", async () => {
  const source = await scratch("source");
  const dest = await scratch("dest");
  await writeText(
    path.join(source, "demo-skill", "SKILL.md"),
    "---\nname: demo-skill\ndescription: A long enough description for routing tests to accept this demo skill and its evals.\n---\n\nBody.\n",
  );
  const first = await installSkills({ source, dest });
  assert.deepEqual(first.installed, ["demo-skill"]);
  assert.equal((await checkSkills({ source, dest })).ok, true);

  await writeText(path.join(source, "demo-skill", "SKILL.md"), "---\nname: demo-skill\ndescription: A long enough description for routing tests to accept this demo skill and its evals.\n---\n\nChanged body.\n");
  const drifted = await checkSkills({ source, dest });
  assert.equal(drifted.ok, false);
  assert.deepEqual(drifted.drifted.map((item) => item.name), ["demo-skill"]);

  const skipped = await installSkills({ source, dest });
  assert.equal(skipped.ok, false);
  assert.equal(skipped.skipped.length, 1);
  const repaired = await installSkills({ source, dest, force: true });
  assert.deepEqual(repaired.updated, ["demo-skill"]);
  assert.equal((await checkSkills({ source, dest })).ok, true);
});

test("generated docs match their sources and name every tool", async () => {
  const report = await checkDocs();
  assert.equal(report.ok, true, JSON.stringify(report.files.filter((file) => file.status !== "ok")));
});
