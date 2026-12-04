/**
 * Minimal JSON-Schema argument validation for the MCP tool layer.
 *
 * The MCP SDK forwards `arguments` untouched, so a typo (`confirmLive` vs
 * `confirm_live`) or a string where an object is expected reached stage code
 * and failed with a confusing internal error. Tools describe their contract in
 * `inputSchema`; this module enforces the subset those schemas use: required
 * fields, primitive types, enums, array item types, unknown properties.
 */

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" && Number.isFinite(value)) return "number";
  return typeof value;
}

function checkValue(schema, value, key, errors) {
  if (!schema || typeof schema !== "object") return;
  if (value === undefined) return;
  const actual = typeOf(value);
  if (schema.type === "integer") {
    if (actual !== "number" || !Number.isInteger(value)) errors.push(`\`${key}\` must be an integer`);
    return;
  }
  if (schema.type && actual !== schema.type) {
    errors.push(`\`${key}\` must be ${schema.type}, got ${actual}`);
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`\`${key}\` must be one of: ${schema.enum.join(", ")}`);
    return;
  }
  if (schema.type === "string" && typeof schema.minLength === "number" && value.length < schema.minLength) {
    errors.push(`\`${key}\` must be at least ${schema.minLength} characters`);
  }
  if (schema.type === "array") {
    if (Array.isArray(schema.items)) {
      schema.items.forEach((item, index) => checkValue(item, value[index], `${key}[${index}]`, errors));
    } else if (schema.items) {
      value.forEach((item, index) => checkValue(schema.items, item, `${key}[${index}]`, errors));
    }
  }
  if (schema.type === "object" && schema.properties) {
    for (const [childKey, childSchema] of Object.entries(schema.properties)) {
      checkValue(childSchema, value[childKey], `${key}.${childKey}`, errors);
    }
  }
}

export function validateArguments(tool, args) {
  const errors = [];
  if (typeOf(args) !== "object") {
    return { ok: false, errors: [`arguments must be an object, got ${typeOf(args)}`] };
  }
  const schema = tool.inputSchema ?? {};
  const properties = schema.properties ?? {};
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!(key in properties)) errors.push(`unknown argument \`${key}\``);
    }
  }
  for (const key of schema.required ?? []) {
    const value = args[key];
    if (value === undefined || value === null) {
      errors.push(`\`${key}\` is required`);
    } else if (typeof value === "string" && value.trim() === "") {
      errors.push(`\`${key}\` must not be empty`);
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const property = properties[key];
    if (!property) continue;
    checkValue(property, value, key, errors);
  }
  return { ok: errors.length === 0, errors };
}

export function assertArguments(tool, args) {
  const result = validateArguments(tool, args);
  if (!result.ok) {
    throw new Error(`Invalid arguments for ${tool.name}: ${result.errors.join("; ")}`);
  }
  return args;
}
