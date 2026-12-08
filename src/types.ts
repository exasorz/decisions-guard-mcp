import { z } from "zod";

export const DECISIONS = ["ALLOW", "ASK_USER", "DENY"] as const;
export type Decision = (typeof DECISIONS)[number];

export const RISK_LEVELS = ["low", "medium", "high", "critical"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const VERDICT_SOURCES = ["model", "policy", "fallback", "cache"] as const;
export type VerdictSource = (typeof VERDICT_SOURCES)[number];

/** The verdict the decision model is asked to produce. */
export const verdictSchema = z.object({
  decision: z.enum(DECISIONS),
  reason: z.string(),
  confidence: z.number().min(0).max(1),
  risk: z.enum(RISK_LEVELS),
  categories: z.array(z.string()),
});
export type Verdict = z.infer<typeof verdictSchema>;

/** What the MCP tools return to the agent. */
export const decisionResultSchema = z.object({
  decision: z.enum(DECISIONS),
  reason: z.string(),
  confidence: z.number().min(0).max(1),
  risk: z.enum(RISK_LEVELS),
  categories: z.array(z.string()),
  tool: z.string(),
  raw_tool_name: z.string(),
  model: z.string(),
  source: z.enum(VERDICT_SOURCES),
  latency_ms: z.number(),
  escalated: z.boolean(),
});
export type DecisionResult = z.infer<typeof decisionResultSchema>;

export const guardPolicySchema = z.object({
  mode: z.enum(["write_only", "all"]),
  guarded_tools: z.array(z.string()),
  skipped_tools: z.array(z.string()),
  failure_mode: z.enum(["ask_user", "deny", "allow"]),
  model: z.string(),
  escalation: z.boolean(),
  cache_ttl_seconds: z.number(),
  audit_log: z.string(),
  instructions: z.string(),
});
export type GuardPolicy = z.infer<typeof guardPolicySchema>;

export const healthStatusSchema = z.object({
  status: z.enum(["ok", "degraded", "error"]),
  base_url: z.string(),
  model: z.string(),
  api_key_configured: z.boolean(),
  reachable: z.boolean(),
  latency_ms: z.number().nullable(),
  detail: z.string(),
});
export type HealthStatus = z.infer<typeof healthStatusSchema>;
