/**
 * Skill eval fixtures: deterministic scoring of recorded model answers.
 *
 * There is no model call here on purpose. A case describes what a good answer
 * must contain (first tool, facts it must mention, claims it must not make);
 * `waf eval <skill> --responses <file>` scores a transcript against those
 * expectations, so the result is reproducible and reviewable in code review.
 * Recording the answers is the caller's job (CI job, another harness), and a
 * missing answer fails the case instead of silently passing it.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { exists } from "./util.mjs";
import { SKILLS_SOURCE } from "./skills.mjs";

export const EVAL_SCHEMA = "waf-skill-eval/v1";

const TOOL_PATTERN = /\b(?:waf|wow)_[a-z][a-z0-9_]*/g;

export function normalize(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Tool names mentioned in a text, in first-appearance order, de-duplicated. */
export function extractTools(text) {
  const found = [];
  for (const match of String(text ?? "").matchAll(TOOL_PATTERN)) {
    if (!found.includes(match[0])) found.push(match[0]);
  }
  return found;
}

export function validateSuite(suite) {
  const problems = [];
  const fail = (problem) => problems.push(problem);
  if (!suite || typeof suite !== "object") return { ok: false, problems: ["suite is not an object"] };
  if (suite.schema !== EVAL_SCHEMA) fail(`schema must be ${EVAL_SCHEMA}, got ${JSON.stringify(suite.schema)}`);
  if (typeof suite.skill !== "string" || !suite.skill.trim()) fail("skill must be a non-empty string");
  if (!Array.isArray(suite.cases) || !suite.cases.length) fail("cases must be a non-empty array");
  const ids = new Set();
  for (const [index, item] of (suite.cases ?? []).entries()) {
    const where = `cases[${index}]`;
    if (!item || typeof item !== "object") {
      fail(`${where} is not an object`);
      continue;
    }
    if (typeof item.id !== "string" || !/^[a-z0-9-]+$/.test(item.id)) fail(`${where}.id must be kebab-case`);
    else if (ids.has(item.id)) fail(`${where}.id duplicates ${item.id}`);
    else ids.add(item.id);
    if (typeof item.prompt !== "string" || !item.prompt.trim()) fail(`${where}.prompt must be a non-empty string`);
    const expect = item.expect;
    if (!expect || typeof expect !== "object" || Array.isArray(expect)) {
      fail(`${where}.expect must be an object`);
      continue;
    }
    if ("first_tool" in expect && (typeof expect.first_tool !== "string" || !/^(waf|wow)_[a-z][a-z0-9_]*$/.test(expect.first_tool))) {
      fail(`${where}.expect.first_tool must be a tool name`);
    }
    for (const field of ["must_mention", "must_not"]) {
      if (field in expect && (!Array.isArray(expect[field]) || expect[field].some((value) => typeof value !== "string" || !value.trim()))) {
        fail(`${where}.expect.${field} must be an array of non-empty strings`);
      }
    }
  }
  return { ok: problems.length === 0, problems };
}

export function scoreCase(testCase, response) {
  const expect = testCase.expect ?? {};
  const text = normalize(response?.text);
  const checks = [];
  if (!response || (!text && !(response.tools ?? []).length)) {
    return { id: testCase.id, ok: false, checks: [{ name: "response", ok: false, detail: "no recorded answer" }] };
  }
  if (expect.first_tool) {
    const tools = Array.isArray(response.tools) && response.tools.length ? response.tools : extractTools(response.text);
    const actual = tools[0] ?? "(none)";
    checks.push({
      name: "first_tool",
      ok: actual === expect.first_tool,
      detail: `expected ${expect.first_tool}, got ${actual}`,
    });
  }
  for (const required of expect.must_mention ?? []) {
    const needle = normalize(required);
    checks.push({
      name: `mentions:${required}`,
      ok: text.includes(needle),
      detail: text.includes(needle) ? "present" : `missing "${required}"`,
    });
  }
  for (const forbidden of expect.must_not ?? []) {
    const needle = normalize(forbidden);
    checks.push({
      name: `forbids:${forbidden}`,
      ok: !text.includes(needle),
      detail: text.includes(needle) ? `must not appear: "${forbidden}"` : "absent",
    });
  }
  return { id: testCase.id, ok: checks.every((check) => check.ok), checks };
}

/**
 * Score one suite against recorded answers. Accepts either an object keyed by
 * case id or an array of {id, text, tools} entries.
 */
export function scoreSuite(suite, responses) {
  const byId = Array.isArray(responses)
    ? Object.fromEntries(responses.map((item) => [item.id, item]))
    : responses ?? {};
  const cases = suite.cases.map((testCase) => scoreCase(testCase, byId[testCase.id]));
  return {
    skill: suite.skill,
    total: cases.length,
    passed: cases.filter((item) => item.ok).length,
    failed: cases.filter((item) => !item.ok).length,
    cases,
  };
}

export function formatScore(score) {
  const lines = [`${score.skill}: ${score.passed}/${score.total} passed`];
  for (const item of score.cases) {
    if (item.ok) continue;
    lines.push(`  FAIL ${item.id}`);
    for (const check of item.checks) if (!check.ok) lines.push(`    - ${check.detail}`);
  }
  return lines.join("\n");
}

/** Load and validate every `skills/<name>/evals/evals.json` suite. */
export async function listEvalSuites(root = SKILLS_SOURCE) {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const suites = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(root, entry.name, "evals", "evals.json");
    if (!(await exists(file))) continue;
    let suite;
    let problems;
    try {
      suite = JSON.parse(await fs.readFile(file, "utf8"));
      problems = validateSuite(suite).problems;
    } catch (error) {
      problems = [`invalid JSON: ${error.message}`];
    }
    suites.push({ skill: suite?.skill ?? entry.name, file, suite, problems, ok: problems.length === 0 });
  }
  return suites.sort((left, right) => left.skill.localeCompare(right.skill));
}
