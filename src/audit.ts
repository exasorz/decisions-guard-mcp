import { appendFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { DecisionResult } from "./types.js";

const SECRET_KEYS = /^(api[_-]?key|authorization|token|password|secret|access[_-]?token)$/i;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth-limit]";
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redact(item, depth + 1));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEYS.test(key) ? "[redacted]" : redact(item, depth + 1);
    }
    return out;
  }
  if (typeof value === "string" && value.length > 2_000) return `${value.slice(0, 2_000)}... [truncated]`;
  return value;
}

export interface AuditEntry {
  result: DecisionResult;
  toolArgs?: unknown;
  intent?: string | undefined;
  cwd?: string | undefined;
  origin: "mcp" | "hook";
}

export class AuditLog {
  private readonly path: string;
  private ready: Promise<void> | undefined;

  constructor(path: string) {
    this.path = resolve(path);
  }

  private async ensureDir(): Promise<void> {
    this.ready ??= mkdir(dirname(this.path), { recursive: true }).then(() => undefined);
    await this.ready;
  }

  async write(entry: AuditEntry): Promise<void> {
    const record = {
      timestamp: new Date().toISOString(),
      origin: entry.origin,
      tool: entry.result.raw_tool_name,
      normalized_tool: entry.result.tool,
      decision: entry.result.decision,
      risk: entry.result.risk,
      confidence: entry.result.confidence,
      categories: entry.result.categories,
      model: entry.result.model,
      source: entry.result.source,
      latency_ms: entry.result.latency_ms,
      escalated: entry.result.escalated,
      reason: entry.result.reason,
      intent: entry.intent ?? null,
      cwd: entry.cwd ?? null,
      args: redact(entry.toolArgs ?? null),
    };
    try {
      await this.ensureDir();
      await appendFile(this.path, `${JSON.stringify(record)}\n`, "utf8");
    } catch (error) {
      // Auditing must never break the guard path.
      console.error(`[decisions-guard] failed to write audit log: ${String(error)}`);
    }
  }
}
