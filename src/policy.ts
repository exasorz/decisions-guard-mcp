import { createHash } from "node:crypto";
import { DecisionApiError, DecisionClient } from "./client.js";
import type { Config } from "./config.js";
import { normalizeToolName, requiresEvaluation, type CanonicalTool } from "./tools.js";
import type { Decision, DecisionResult, GuardPolicy, Verdict } from "./types.js";

export interface EvaluateInput {
  toolName: string;
  toolArgs?: unknown;
  intent?: string | undefined;
  cwd?: string | undefined;
}

interface CacheEntry {
  verdict: Verdict;
  model: string;
  escalated: boolean;
  expiresAt: number;
}

const FAILURE_DECISION: Record<Config["failureMode"], Decision> = {
  ask_user: "ASK_USER",
  deny: "DENY",
  allow: "ALLOW",
};

function cacheKey(canonical: CanonicalTool, toolArgs: unknown): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(toolArgs ?? null);
  } catch {
    serialized = String(toolArgs);
  }
  return createHash("sha256").update(`${canonical}\u0000${serialized}`).digest("hex");
}

export class Guard {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly config: Config,
    private readonly client: DecisionClient,
  ) {}

  policy(): GuardPolicy {
    return {
      mode: this.config.guardMode,
      guarded_tools: [...this.config.guardedTools],
      skipped_tools: [...this.config.skippedTools],
      failure_mode: this.config.failureMode,
      model: this.config.model,
      escalation: this.config.escalation,
      cache_ttl_seconds: this.config.cacheTtlMs / 1000,
      audit_log: this.config.auditLogPath,
      instructions:
        "Call evaluate_tool_call before every guarded tool call. Run the tool only when decision is ALLOW. " +
        "When decision is ASK_USER, ask the user for confirmation and quote the reason. " +
        "When decision is DENY, do not run the tool and explain why.",
    };
  }

  private fallback(toolName: string, canonical: CanonicalTool, reason: string, latencyMs: number): DecisionResult {
    return {
      decision: FAILURE_DECISION[this.config.failureMode],
      reason,
      confidence: 0,
      risk: "high",
      categories: ["guard-unavailable"],
      tool: canonical,
      raw_tool_name: toolName,
      model: this.config.model,
      source: "fallback",
      latency_ms: latencyMs,
      escalated: false,
    };
  }

  async evaluate(input: EvaluateInput): Promise<DecisionResult> {
    const canonical = normalizeToolName(input.toolName);

    if (
      !requiresEvaluation(canonical, {
        mode: this.config.guardMode,
        guardedTools: this.config.guardedTools,
        skippedTools: this.config.skippedTools,
      })
    ) {
      return {
        decision: "ALLOW",
        reason: `Tool "${input.toolName}" is outside the guard scope (${this.config.guardMode}).`,
        confidence: 1,
        risk: "low",
        categories: ["not-guarded"],
        tool: canonical,
        raw_tool_name: input.toolName,
        model: "policy",
        source: "policy",
        latency_ms: 0,
        escalated: false,
      };
    }

    const key = cacheKey(canonical, input.toolArgs);
    if (this.config.cacheTtlMs > 0) {
      const hit = this.cache.get(key);
      if (hit !== undefined && hit.expiresAt > Date.now()) {
        return {
          ...hit.verdict,
          tool: canonical,
          raw_tool_name: input.toolName,
          model: hit.model,
          source: "cache",
          latency_ms: 0,
          escalated: hit.escalated,
        };
      }
      if (hit !== undefined) this.cache.delete(key);
    }

    try {
      const response = await this.client.decide({
        input: {
          toolName: input.toolName,
          canonicalTool: canonical,
          toolArgs: input.toolArgs,
          intent: input.intent,
          cwd: input.cwd,
        },
      });

      if (this.config.cacheTtlMs > 0) {
        this.cache.set(key, {
          verdict: response.verdict,
          model: response.model,
          escalated: response.escalated,
          expiresAt: Date.now() + this.config.cacheTtlMs,
        });
      }

      return {
        ...response.verdict,
        tool: canonical,
        raw_tool_name: input.toolName,
        model: response.model,
        source: "model",
        latency_ms: response.latencyMs,
        escalated: response.escalated,
      };
    } catch (error) {
      const detail = error instanceof DecisionApiError ? error.message : String(error);
      return this.fallback(
        input.toolName,
        canonical,
        `Decisions API unavailable (${detail}). Falling back to ${this.config.failureMode}.`,
        0,
      );
    }
  }

  clearCache(): void {
    this.cache.clear();
  }
}
