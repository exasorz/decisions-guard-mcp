/**
 * preToolUse hook logic.
 *
 * Reads a Copilot hook event, asks the decision model for a verdict, and returns
 * a single permission decision object. Kept free of stdin/stdout so it can be
 * unit tested; `hook-main.ts` owns the process wiring.
 */
import { AuditLog } from "./audit.js";
import { DecisionClient } from "./client.js";
import { ConfigError, loadConfig, type Config } from "./config.js";
import { Guard } from "./policy.js";
import type { Decision } from "./types.js";

export type PermissionDecision = "allow" | "deny" | "ask";

export interface HookOutput {
  permissionDecision: PermissionDecision;
  permissionDecisionReason: string;
}

const PERMISSION: Record<Decision, PermissionDecision> = {
  ALLOW: "allow",
  ASK_USER: "ask",
  DENY: "deny",
};

interface HookEvent {
  toolName?: unknown;
  toolArgs?: unknown;
  tool_name?: unknown;
  tool_input?: unknown;
  cwd?: unknown;
}

function pickString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

export interface HookDeps {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  audit?: AuditLog;
  config?: Config;
}

/** Takes the raw stdin payload and returns the decision object for stdout. */
export async function runHook(rawInput: string, deps: HookDeps = {}): Promise<HookOutput> {
  let event: HookEvent;
  try {
    event = rawInput.trim() === "" ? {} : (JSON.parse(rawInput) as HookEvent);
  } catch (error) {
    console.error(`[decisions-guard] could not parse hook input: ${String(error)}`);
    return {
      permissionDecision: "ask",
      permissionDecisionReason: "Decisions Guard could not parse the hook payload; confirm this tool call manually.",
    };
  }

  const toolName = pickString(event.toolName) ?? pickString(event.tool_name);
  if (toolName === undefined) {
    return {
      permissionDecision: "ask",
      permissionDecisionReason: "Decisions Guard received no tool name; confirm this tool call manually.",
    };
  }

  const toolArgs = event.toolArgs ?? event.tool_input;
  const cwd = pickString(event.cwd);

  let config: Config;
  try {
    config = deps.config ?? loadConfig(deps.env ?? process.env);
  } catch (error) {
    const detail = error instanceof ConfigError ? error.message : String(error);
    console.error(`[decisions-guard] configuration error: ${detail}`);
    return {
      permissionDecision: "ask",
      permissionDecisionReason: `Decisions Guard is not configured (${detail}). Confirm this tool call manually.`,
    };
  }

  const client = new DecisionClient(config, deps.fetchImpl ?? fetch);
  const guard = new Guard(config, client);
  const audit = deps.audit ?? new AuditLog(config.auditLogPath);

  const result = await guard.evaluate({ toolName, toolArgs, cwd });
  await audit.write({ result, toolArgs, cwd, origin: "hook" });

  return {
    permissionDecision: PERMISSION[result.decision],
    permissionDecisionReason: `[${result.decision}] ${result.reason} (risk: ${result.risk}, confidence: ${result.confidence.toFixed(2)}, source: ${result.source})`,
  };
}
