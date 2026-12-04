import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const DEFAULT_TIMEOUT_MS = Number(process.env.WAF_LOCK_TIMEOUT_MS ?? 15000);
const DEFAULT_STALE_MS = Number(process.env.WAF_LOCK_STALE_MS ?? 120000);
const MIN_RETRY_MS = 5;
const MAX_RETRY_MS = 100;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelay(attempt) {
  const backoff = Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** Math.min(attempt, 5));
  return backoff + Math.floor(Math.random() * MIN_RETRY_MS);
}

async function removeWithRetry(file) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rm(file, { force: true });
      return;
    } catch (error) {
      if (error.code === "ENOENT") return;
      // Windows returns EPERM/EACCES for a file that is still delete-pending
      // from a concurrent release; a short retry is the normal resolution.
      if (!["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= 6) throw error;
      await sleep(10 * (attempt + 1));
    }
  }
}

async function readOwner(lockPath) {
  try {
    const raw = await fs.readFile(lockPath, "utf8");
    const owner = JSON.parse(raw);
    return typeof owner === "object" && owner !== null ? owner : { at: 0 };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    // Contention on Windows can surface as EPERM/EACCES while the previous
    // owner's delete is still pending; report no readable owner and retry.
    if (["EPERM", "EACCES", "EBUSY"].includes(error.code)) return null;
    // A truncated or hand-written lock is treated as old and reclaimable; the
    // file still exists, so the caller may steal it once staleMs has elapsed.
    try {
      const stat = await fs.stat(lockPath);
      return { at: stat.mtimeMs };
    } catch {
      return null;
    }
  }
}

/**
 * Acquire an exclusive lock file. The lock is created with O_EXCL, so two
 * processes can never both believe they own it. A lock older than staleMs is
 * reclaimed by renaming it away first: rename is atomic, so only one contender
 * wins the steal and the loser simply retries.
 *
 * @param {string} lockPath
 * @param {{timeoutMs?: number, staleMs?: number, reason?: string}} [options]
 * @returns {Promise<{release: () => Promise<void>, token: string}>}
 */
export async function acquireLock(lockPath, options = {}) {
  const timeoutMs = Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const staleMs = Number(options.staleMs ?? DEFAULT_STALE_MS);
  const token = randomUUID();
  const startedAt = Date.now();
  let attempt = 0;

  await fs.mkdir(path.dirname(lockPath), { recursive: true });

  for (;;) {
    try {
      const handle = await fs.open(lockPath, "wx");
      try {
        await handle.writeFile(
          `${JSON.stringify({ token, pid: process.pid, at: Date.now(), reason: options.reason ?? null })}\n`,
          "utf8",
        );
      } finally {
        await handle.close();
      }
      let released = false;
      return {
        token,
        async release() {
          if (released) return;
          released = true;
          const owner = await readOwner(lockPath);
          // Never delete a lock that was stolen and re-created by someone else
          // while this holder was still running. If the ownership cannot be
          // read back, leave the file alone: a stale timeout reclaims it far
          // more safely than deleting a lock we may no longer own.
          if (!owner || (owner.token && owner.token !== token)) return;
          await removeWithRetry(lockPath);
        },
      };
    } catch (error) {
      if (!["EEXIST", "EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
    }

    const owner = await readOwner(lockPath);
    if (owner && Date.now() - Number(owner.at ?? 0) > staleMs) {
      const stalePath = `${lockPath}.stale-${token}`;
      try {
        await fs.rename(lockPath, stalePath);
        await removeWithRetry(stalePath);
        continue;
      } catch (error) {
        if (error.code !== "ENOENT") {
          // Windows can refuse the rename while the owner still holds a handle;
          // fall through to a normal retry instead of failing the whole call.
        }
      }
    }

    if (Date.now() - startedAt >= timeoutMs) {
      const holder = owner ? `pid ${owner.pid ?? "?"} since ${new Date(Number(owner.at ?? 0)).toISOString()}` : "unknown";
      throw new Error(`Timed out after ${timeoutMs}ms waiting for lock ${lockPath} (held by ${holder})`);
    }
    await sleep(retryDelay(attempt));
    attempt += 1;
  }
}

/**
 * Run `fn` while holding the lock and always release it, including on throw.
 *
 * @template T
 * @param {string} lockPath
 * @param {() => Promise<T>} fn
 * @param {{timeoutMs?: number, staleMs?: number, reason?: string}} [options]
 * @returns {Promise<T>}
 */
export async function withLock(lockPath, fn, options = {}) {
  const lock = await acquireLock(lockPath, options);
  try {
    return await fn();
  } finally {
    await lock.release();
  }
}
