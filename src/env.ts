import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Minimal `.env` loader.
 *
 * `process.loadEnvFile` never overwrites an existing key, which breaks the common
 * case where an MCP client passes `DECISION_BASE_URL=""` for a variable it does not
 * know. Here a key is filled when it is missing or empty, so a real environment
 * variable still wins over the file.
 */
export function loadDotEnv(path = resolve(process.cwd(), ".env")): void {
  if (!existsSync(path)) return;

  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    console.error(`[decisions-guard] could not read ${path}: ${String(error)}`);
    return;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;

    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match === null) continue;

    const key = match[1];
    if (key === undefined) continue;

    let value = (match[2] ?? "").trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      const comment = value.indexOf(" #");
      if (comment !== -1) value = value.slice(0, comment).trim();
    }

    const current = process.env[key];
    if (current === undefined || current === "") {
      process.env[key] = value;
    }
  }
}
