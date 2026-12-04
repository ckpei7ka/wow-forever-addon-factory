/**
 * Writable-path scope for tools that accept an arbitrary `dir` or `vault`.
 *
 * Every stage writes into the factory workspace, so a client that passes
 * `dir: "C:/Windows"` (by mistake or on purpose) would write there. The guard
 * keeps writes inside the factory root, the current working directory, and any
 * directory the operator explicitly allows with WAF_ALLOWED_ROOTS (path-list,
 * os delimiter separated). Read-only tools stay unrestricted on purpose.
 */
import path from "node:path";
import { ROOT } from "./util.mjs";

export function allowedRoots(env = process.env) {
  const roots = [ROOT, process.cwd()];
  for (const entry of String(env.WAF_ALLOWED_ROOTS ?? "").split(path.delimiter)) {
    if (entry.trim()) roots.push(path.resolve(entry.trim()));
  }
  return [...new Set(roots.map((root) => path.resolve(root)))];
}

export function isInside(root, target) {
  const base = process.platform === "win32" ? root.toLowerCase() : root;
  const candidate = process.platform === "win32" ? target.toLowerCase() : target;
  const relative = path.relative(base, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function assertWritablePath(value, label = "path", env = process.env) {
  if (value === undefined || value === null || value === "") {
    throw new Error(`${label} is required`);
  }
  const target = path.resolve(String(value));
  if (path.parse(target).root === target) {
    throw new Error(`${label} must be a directory inside the workspace, not a drive root: ${target}`);
  }
  const roots = allowedRoots(env);
  if (!roots.some((root) => isInside(root, target))) {
    throw new Error(
      `${label} escapes the allowed roots: ${target}. ` +
        `Allowed: ${roots.join(", ")}. Set WAF_ALLOWED_ROOTS (path-list) to allow another directory explicitly.`,
    );
  }
  return target;
}
