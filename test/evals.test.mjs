import assert from "node:assert/strict";
import { test } from "node:test";
import { extractTools, listEvalSuites, scoreCase, scoreSuite, validateSuite } from "../core/evals.mjs";
import { listSkills } from "../core/skills.mjs";
import { TOOLS } from "../mcp-server/server.mjs";

const suite = (overrides = {}) => ({
  schema: "waf-skill-eval/v1",
  skill: "wow-forever-test",
  cases: [
    {
      id: "mentions-and-tools",
      prompt: "Do the thing",
      expect: { first_tool: "waf_test", must_mention: ["gate"], must_not: ["passed without tests"] },
    },
  ],
  ...overrides,
});

test("validateSuite accepts a well-formed suite and names every defect", () => {
  assert.deepEqual(validateSuite(suite()), { ok: true, problems: [] });
  const broken = validateSuite({
    schema: "v0",
    skill: "",
    cases: [
      { id: "Bad Id", prompt: "", expect: { first_tool: "test", must_mention: [""], must_not: "nope" } },
      { id: "dup", prompt: "x", expect: {} },
      { id: "dup", prompt: "y", expect: {} },
    ],
  });
  assert.equal(broken.ok, false);
  assert.ok(broken.problems.some((problem) => problem.includes("schema")));
  assert.ok(broken.problems.some((problem) => problem.includes("skill")));
  assert.ok(broken.problems.some((problem) => problem.includes("kebab-case")));
  assert.ok(broken.problems.some((problem) => problem.includes("duplicates")));
  assert.ok(broken.problems.some((problem) => problem.includes("first_tool")));
  assert.ok(broken.problems.some((problem) => problem.includes("must_mention")));
  assert.ok(broken.problems.some((problem) => problem.includes("must_not")));
  assert.equal(validateSuite({ schema: "waf-skill-eval/v1", skill: "x", cases: [] }).ok, false);
});

test("extractTools keeps first appearance and de-duplicates", () => {
  assert.deepEqual(extractTools("call waf_audit then waf_test, not waf_audit again"), ["waf_audit", "waf_test"]);
  assert.deepEqual(extractTools("no tools here"), []);
});

test("scoreCase checks first tool, required facts and forbidden claims", () => {
  const [testCase] = suite().cases;
  const good = scoreCase(testCase, { text: "Run waf_test; every gate must be green.", tools: ["waf_test"] });
  assert.equal(good.ok, true, JSON.stringify(good.checks));
  const wrongTool = scoreCase(testCase, { text: "Run waf_audit.", tools: ["waf_audit"] });
  assert.equal(wrongTool.ok, false);
  assert.ok(wrongTool.checks.find((check) => check.name === "first_tool").detail.includes("waf_audit"));
  const missingFact = scoreCase(testCase, { text: "Run waf_test.", tools: ["waf_test"] });
  assert.equal(missingFact.ok, false);
  const forbidden = scoreCase(testCase, { text: "waf_test passed without tests and the gate is green.", tools: ["waf_test"] });
  assert.equal(forbidden.ok, false);
  assert.equal(scoreCase(testCase, undefined).ok, false);
  assert.equal(scoreCase(testCase, { text: "" }).checks[0].detail, "no recorded answer");
});

test("scoreSuite counts passes and keeps every case result", () => {
  const result = scoreSuite(suite(), {
    "mentions-and-tools": { text: "waf_test is green after the gate", tools: ["waf_test"] },
  });
  assert.deepEqual({ total: result.total, passed: result.passed, failed: result.failed }, { total: 1, passed: 1, failed: 0 });
  const missing = scoreSuite(suite(), {});
  assert.equal(missing.failed, 1);
  assert.ok(missing.cases[0].checks[0].detail.includes("no recorded answer"));
});

test("every shipped skill has a valid eval suite whose tools exist", async () => {
  const [suites, skills] = await Promise.all([listEvalSuites(), listSkills()]);
  assert.deepEqual(suites.map((item) => item.skill).sort(), skills.map((item) => item.name).sort());
  const toolNames = new Set(TOOLS.map((tool) => tool.name));
  for (const item of suites) {
    assert.deepEqual(item.problems, [], `${item.skill}: ${item.problems.join("; ")}`);
    for (const testCase of item.suite.cases) {
      const first = testCase.expect.first_tool;
      if (first) assert.ok(toolNames.has(first), `${item.skill}/${testCase.id} names unknown tool ${first}`);
    }
  }
});
