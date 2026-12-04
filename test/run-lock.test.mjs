import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { acquireLock, withLock } from "../core/lock.mjs";
import { finishStage, loadRun, newRun, startStage } from "../core/run.mjs";
import { RUNS_DIR } from "../core/util.mjs";

async function tempDir(prefix = "waf-lock-") {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test("withLock serialises writers instead of interleaving them", async () => {
  const dir = await tempDir();
  const lockPath = path.join(dir, "counter.lock");
  let inFlight = 0;
  let maxInFlight = 0;
  let counter = 0;
  try {
    await Promise.all(
      Array.from({ length: 12 }, () =>
        withLock(lockPath, async () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          const value = counter;
          await new Promise((resolve) => setTimeout(resolve, 5));
          counter = value + 1;
          inFlight -= 1;
        }),
      ),
    );
    assert.equal(counter, 12, "no increment was lost");
    assert.equal(maxInFlight, 1, "critical sections never overlapped");
    await assert.rejects(fs.access(lockPath), /ENOENT/, "lock file is removed after the last writer");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("acquireLock times out with the holder in the message", async () => {
  const dir = await tempDir();
  const lockPath = path.join(dir, "held.lock");
  const held = await acquireLock(lockPath);
  try {
    await assert.rejects(acquireLock(lockPath, { timeoutMs: 120 }), /Timed out after 120ms .*held by pid/);
  } finally {
    await held.release();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("a stale lock is reclaimed by exactly one contender", async () => {
  const dir = await tempDir();
  const lockPath = path.join(dir, "stale.lock");
  try {
    await fs.writeFile(lockPath, `${JSON.stringify({ token: "dead", pid: 999999, at: Date.now() - 60000 })}\n`);
    const a = await acquireLock(lockPath, { staleMs: 1000, timeoutMs: 2000 });
    const owner = JSON.parse(await fs.readFile(lockPath, "utf8"));
    assert.notEqual(owner.token, "dead");
    assert.equal(owner.pid, process.pid);
    await a.release();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("release never deletes a lock re-created by another owner", async () => {
  const dir = await tempDir();
  const lockPath = path.join(dir, "handover.lock");
  try {
    const first = await acquireLock(lockPath);
    // Simulate a stale steal while the first holder was still alive.
    await fs.writeFile(lockPath, `${JSON.stringify({ token: "successor", pid: process.pid, at: Date.now() })}\n`);
    await first.release();
    const owner = JSON.parse(await fs.readFile(lockPath, "utf8"));
    assert.equal(owner.token, "successor", "the successor's lock survives the old release");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("concurrent stage updates on one run are not lost", async () => {
  const id = `tmp-lock-${process.pid}-${Date.now()}`;
  await newRun({ id, name: "Lock Test", description: "concurrency probe for run.json" });
  const dir = path.join(RUNS_DIR, id);
  try {
    const writes = 20;
    await Promise.all(Array.from({ length: writes }, () => startStage(id, "intake")));
    const { run } = await loadRun(id);
    assert.equal(run.stages.intake.attempts, writes, "every attempt was persisted");
    assert.equal(run.events.filter((event) => event.type === "stage.started").length, writes, "every event was persisted");

    await finishStage(id, "intake", { status: "failed", gates: [{ id: "probe", ok: false, detail: "expected" }] });
    const after = await loadRun(id);
    assert.equal(after.run.status, "blocked");
    assert.equal(after.run.stages.intake.status, "failed");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
