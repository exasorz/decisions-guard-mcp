import {
  CANONICAL_TOOLS,
  DEFAULT_GUARDED_TOOLS,
  DEFAULT_SKIPPED_TOOLS,
  isCanonicalTool,
  normalizeToolName,
  type CanonicalTool,
} from "./tools.js";

export type DecisionApiType = "systemone" | "decisions";
export type FailureMode = "ask_user" | "deny" | "allow";
export type GuardMode = "write_only" | "all";

/** Path appended to DECISION_BASE_URL for each API type. */
export const API_PATHS: Record<DecisionApiType, string> = {
  systemone: "systemone",
  decisions: "decisions",
};

export interface Config {
  baseUrl: string;
  apiKey: string;
  /** Which endpoint decides by default: /systemone or /decisions. */
  apiType: DecisionApiType;
  /** Model name sent in the request body. */
  model: string;
  escalation: boolean;
  escalateConfidence: number;
  timeoutMs: number;
  maxRetries: number;
  cacheTtlMs: number;
  failureMode: FailureMode;
  guardMode: GuardMode;
  /** Canonical tools evaluated in `write_only` mode. */
  guardedTools: readonly CanonicalTool[];
  /** Canonical tools skipped in `write_only` mode. */
  skippedTools: readonly CanonicalTool[];
  auditLogPath: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const API_TYPES: readonly DecisionApiType[] = ["systemone", "decisions"];
/** Legacy values accepted so existing .env files keep working; normalized to the canonical name. */
const API_TYPE_ALIASES: Record<string, DecisionApiType> = {
  "system-one": "systemone",
  decision: "decisions",
};
const FAILURE_MODES: readonly FailureMode[] = ["ask_user", "deny", "allow"];
const GUARD_MODES: readonly GuardMode[] = ["write_only", "all"];

function readString(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const raw = env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function readRequired(env: NodeJS.ProcessEnv, name: string, hint: string): string {
  const value = readString(env, name);
  if (value === undefined) {
    throw new ConfigError(`${name} environment variable is required (${hint}).`);
  }
  return value;
}

function readNumber(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = readString(env, name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new ConfigError(`${name} must be a number, got ${JSON.stringify(raw)}`);
  }
  if (value < min || value > max) {
    throw new ConfigError(`${name} must be between ${min} and ${max}, got ${value}`);
  }
  return value;
}

function readEnum<T extends string>(env: NodeJS.ProcessEnv, name: string, allowed: readonly T[], fallback: T): T {
  const raw = readString(env, name)?.toLowerCase();
  if (raw === undefined) return fallback;
  const match = allowed.find((candidate) => candidate === raw);
  if (match === undefined) {
    throw new ConfigError(`${name} must be one of ${allowed.join(", ")}, got ${JSON.stringify(raw)}`);
  }
  return match;
}

function readBoolean(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = readString(env, name)?.toLowerCase();
  if (raw === undefined) return fallback;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  throw new ConfigError(`${name} must be a boolean (on/off), got ${JSON.stringify(raw)}`);
}

function readToolList(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: readonly CanonicalTool[],
): readonly CanonicalTool[] {
  const raw = readString(env, name);
  if (raw === undefined) return fallback;

  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  if (entries.length === 0) {
    throw new ConfigError(`${name} must list at least one tool, got ${JSON.stringify(raw)}`);
  }

  const tools: CanonicalTool[] = [];
  for (const entry of entries) {
    const lower = entry.toLowerCase();
    const canonical = isCanonicalTool(lower) ? lower : normalizeToolName(entry);
    // Unknown names normalize to "other", so only an explicit "other" is accepted.
    if (canonical === "other" && lower !== "other") {
      throw new ConfigError(
        `${name} must use canonical tool names (${CANONICAL_TOOLS.join(", ")}), got ${JSON.stringify(entry)}`,
      );
    }
    if (!tools.includes(canonical)) tools.push(canonical);
  }
  return tools;
}

function readApiType(env: NodeJS.ProcessEnv): DecisionApiType {
  const raw = readString(env, "DECISION_API_TYPE")?.toLowerCase();
  if (raw === undefined) return "systemone";
  const canonical = API_TYPE_ALIASES[raw] ?? raw;
  const match = API_TYPES.find((candidate) => candidate === canonical);
  if (match === undefined) {
    throw new ConfigError(
      `DECISION_API_TYPE must be one of ${API_TYPES.join(", ")}, got ${JSON.stringify(raw)}`,
    );
  }
  return match;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const baseUrl = readRequired(env, "DECISION_BASE_URL", "for example http://127.0.0.1:4000/v1");

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new ConfigError(`DECISION_BASE_URL is not a valid URL: ${JSON.stringify(baseUrl)}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConfigError(`DECISION_BASE_URL must use http or https, got ${parsed.protocol}`);
  }

  const guardedTools = readToolList(env, "GUARDED_TOOLS", DEFAULT_GUARDED_TOOLS);
  const skippedTools = readToolList(env, "SKIPPED_TOOLS", DEFAULT_SKIPPED_TOOLS);
  const overlap = guardedTools.filter((tool) => skippedTools.includes(tool));
  if (overlap.length > 0) {
    throw new ConfigError(
      `GUARDED_TOOLS and SKIPPED_TOOLS must not overlap, got ${overlap.map((tool) => JSON.stringify(tool)).join(", ")}`,
    );
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    apiKey: readRequired(env, "DECISION_API_KEY", "the gateway API key"),
    apiType: readApiType(env),
    model: readRequired(env, "DECISION_MODEL", "the model name the gateway should route to"),
    escalation: readBoolean(env, "DECISION_ESCALATION", false),
    escalateConfidence: readNumber(env, "DECISION_ESCALATE_CONFIDENCE", 0.6, 0, 1),
    timeoutMs: Math.round(readNumber(env, "DECISION_TIMEOUT_SECONDS", 10, 0.1, 300) * 1000),
    maxRetries: Math.round(readNumber(env, "DECISION_MAX_RETRIES", 2, 0, 10)),
    cacheTtlMs: Math.round(readNumber(env, "DECISION_CACHE_TTL_SECONDS", 0, 0, 86_400) * 1000),
    failureMode: readEnum(env, "DECISION_FAILURE_MODE", FAILURE_MODES, "ask_user"),
    guardMode: readEnum(env, "GUARD_MODE", GUARD_MODES, "write_only"),
    guardedTools,
    skippedTools,
    auditLogPath: readString(env, "GUARD_AUDIT_LOG") ?? "logs/audit.jsonl",
  };
}
