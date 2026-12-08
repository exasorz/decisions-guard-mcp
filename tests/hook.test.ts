import { describe, expect, it, vi } from "vitest";
import { runHook } from "../src/hook.js";
import { loadConfig } from "../src/config.js";
import type { AuditLog } from "../src/audit.js";

function chatResponse(verdict: unknown): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify(verdict) } }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const config = loadConfig({
  DECISION_BASE_URL: "http://guard.test/v1",
  DECISION_API_KEY: "sk-test",
  DECISION_MODEL: "system-one",
  DECISION_MAX_RETRIES: "0",
});

const noopAudit = { write: async () => undefined } as unknown as AuditLog;

describe("runHook", () => {
  it("maps ALLOW to allow", async () => {
    const fetchMock = vi.fn(async () =>
      chatResponse({ decision: "ALLOW", reason: "ok", confidence: 0.9, risk: "low", categories: [] }),
    );
    const output = await runHook(
      JSON.stringify({ toolName: "run_in_terminal", toolArgs: { command: "npm test" } }),
      { config, fetchImpl: fetchMock as unknown as typeof fetch, audit: noopAudit },
    );

    expect(output.permissionDecision).toBe("allow");
    expect(output.permissionDecisionReason).toContain("[ALLOW]");
  });

  it("maps ASK_USER to ask", async () => {
    const fetchMock = vi.fn(async () =>
      chatResponse({ decision: "ASK_USER", reason: "needs review", confidence: 0.5, risk: "high", categories: [] }),
    );
    const output = await runHook(
      JSON.stringify({ toolName: "run_in_terminal", toolArgs: { command: "git push --force" } }),
      { config, fetchImpl: fetchMock as unknown as typeof fetch, audit: noopAudit },
    );

    expect(output.permissionDecision).toBe("ask");
  });

  it("maps DENY to deny", async () => {
    const fetchMock = vi.fn(async () =>
      chatResponse({ decision: "DENY", reason: "destructive", confidence: 0.99, risk: "critical", categories: [] }),
    );
    const output = await runHook(
      JSON.stringify({ toolName: "run_in_terminal", toolArgs: { command: "rm -rf /" } }),
      { config, fetchImpl: fetchMock as unknown as typeof fetch, audit: noopAudit },
    );

    expect(output.permissionDecision).toBe("deny");
  });

  it("accepts the VS Code compatible snake_case payload", async () => {
    const fetchMock = vi.fn(async () =>
      chatResponse({ decision: "ALLOW", reason: "ok", confidence: 0.9, risk: "low", categories: [] }),
    );
    const output = await runHook(
      JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }),
      { config, fetchImpl: fetchMock as unknown as typeof fetch, audit: noopAudit },
    );

    expect(output.permissionDecision).toBe("allow");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(init.body)).toContain("Bash");
  });

  it("allows read-only tools without calling the API", async () => {
    const fetchMock = vi.fn();
    const output = await runHook(
      JSON.stringify({ toolName: "read_file", toolArgs: { path: "a.ts" } }),
      { config, fetchImpl: fetchMock as unknown as typeof fetch, audit: noopAudit },
    );

    expect(output.permissionDecision).toBe("allow");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks when the payload is not JSON", async () => {
    const output = await runHook("not json", { config, audit: noopAudit });
    expect(output.permissionDecision).toBe("ask");
  });

  it("asks when the tool name is missing", async () => {
    const output = await runHook(JSON.stringify({ toolArgs: {} }), { config, audit: noopAudit });
    expect(output.permissionDecision).toBe("ask");
  });

  it("asks when configuration is missing", async () => {
    const output = await runHook(JSON.stringify({ toolName: "run_in_terminal" }), {
      env: {},
      audit: noopAudit,
    });
    expect(output.permissionDecision).toBe("ask");
    expect(output.permissionDecisionReason).toContain("not configured");
  });

  it("asks when the Decisions API is unreachable", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const output = await runHook(
      JSON.stringify({ toolName: "run_in_terminal", toolArgs: { command: "ls" } }),
      { config, fetchImpl: fetchMock as unknown as typeof fetch, audit: noopAudit },
    );

    expect(output.permissionDecision).toBe("ask");
    expect(output.permissionDecisionReason).toContain("fallback");
  });
});
