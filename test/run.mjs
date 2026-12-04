/**
 * Single-process test entry point.
 *
 * The DSH sandbox forbids spawning child processes, so `node --test` (which
 * spawns one child per file) fails with EPERM. Importing the test files into one
 * process keeps `node:test` working under the sandbox and on CI alike.
 */
import "./core.test.mjs";
import "./agent-models.test.mjs";
import "./tooling.test.mjs";
import "./run-lock.test.mjs";
import "./mcp-protocol.test.mjs";
import "./evals.test.mjs";
