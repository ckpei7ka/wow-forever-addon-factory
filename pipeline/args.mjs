export function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  const lists = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const [rawKey, inline] = token.slice(2).split("=", 2);
    const key = rawKey.trim();
    if (inline !== undefined) {
      assign(key, inline);
      continue;
    }
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      assign(key, next);
      index += 1;
    } else {
      assign(key, true);
    }
  }
  function assign(key, value) {
    if (["must-have", "nice-to-have", "tag", "exclude"].includes(key)) {
      lists[key] = [...(lists[key] ?? []), value];
      return;
    }
    flags[key] = value;
  }
  return { positionals, flags, lists, has: (key) => Object.hasOwn(flags, key), get: (key, fallback) => flags[key] ?? fallback };
}

export function boolFlag(value, fallback = false) {
  if (value === undefined) return fallback;
  if (value === true) return true;
  if (typeof value === "string") return !["0", "false", "no", "off"].includes(value.toLowerCase());
  return Boolean(value);
}

export function listFlag(value, fallback = []) {
  if (value === undefined) return fallback;
  if (Array.isArray(value)) return value.flatMap((item) => String(item).split(",")).map((item) => item.trim()).filter(Boolean);
  return String(value).split(",").map((item) => item.trim()).filter(Boolean);
}
