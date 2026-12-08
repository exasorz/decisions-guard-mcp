import { describe, expect, it, vi } from "vitest";
import { DecisionClient } from "../src/client.js";
import { loadConfig } from "../src/config.js";
import { Guard } from "../src/policy.js";

function makeGuard(overrides: Record<string, string> = {}, fetchImpl?: typeof fetch) {
  const config = loadConfig({
    DECISION_BASE_URL: "http://guard.test/v1",
    DECISION_API_KEY: "sk-test",
    DECISION_MODEL: "system-one",
    DECISION_MAX_RETRIES: "0",
    ...overrides,
  });
  const client = new DecisionClient(config, fetchImpl ?? (fetch as typeof fetch));
  return { guard: new Guard(config, client), config };
}

function chatResponse(verdict: unknown): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify(verdict) } }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const allowVerdict = {
  decision: "ALLOW",
  reason: "Runs the test suite.",
  confidence: 0.9,
  risk: "low",
  categories: ["build"],
};

describe("Guard.evaluate", () => {
  it("short-circuits read-only tools without calling the API", async () => {
    const fetchMock = vi.fn();
    const { guard } = makeGuard({}, fetchMock as unknown as typeof fetch);

    const result = await guard.evaluate({ toolName: "read_file", toolArgs: { path: "a.ts" } });

    expect(result.decision).toBe("ALLOW");
    expect(result.source).toBe("policy");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("evaluates mutating tools through the API", async () => {
    const fetchMock = vi.fn(async () => chatResponse(allowVerdict));
    const { guard } = makeGuard({}, fetchMock as unknown as typeof fetch);

    const result = await guard.evaluate({ toolName: "run_in_terminal", toolArgs: { command: "npm test" } });

    expect(result.decision).toBe("ALLOW");
    expect(result.source).toBe("model");
    expect(result.tool).toBe("terminal");
    expect(result.raw_tool_name).toBe("run_in_terminal");
  });

  it("falls back to ASK_USER when the API fails", async () => {
    const fetchMock = vi.fn(async () => new Response("boom", { status: 500 }));
    const { guard } = makeGuard({}, fetchMock as unknown as typeof fetch);

    const result = await guard.evaluate({ toolName: "run_in_terminal", toolArgs: { command: "ls" } });

    expect(result.decision).toBe("ASK_USER");
    expect(result.source).toBe("fallback");
    expect(result.categories).toContain("guard-unavailable");
  });

  it("honours DECISION_FAILURE_MODE=deny", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const { guard } = makeGuard({ DECISION_FAILURE_MODE: "deny" }, fetchMock as unknown as typeof fetch);

    const result = await guard.evaluate({ toolName: "delete_file", toolArgs: { path: "a.ts" } });
    expect(result.decision).toBe("DENY");
  });

  it("caches verdicts when a TTL is configured", async () => {
    const fetchMock = vi.fn(async () => chatResponse(allowVerdict));
    const { guard } = makeGuard({ DECISION_CACHE_TTL_SECONDS: "60" }, fetchMock as unknown as typeof fetch);

    const first = await guard.evaluate({ toolName: "run_in_terminal", toolArgs: { command: "npm test" } });
    const second = await guard.evaluate({ toolName: "run_in_terminal", toolArgs: { command: "npm test" } });

    expect(first.source).toBe("model");
    expect(second.source).toBe("cache");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not cache when the TTL is zero", async () => {
    const fetchMock = vi.fn(async () => chatResponse(allowVerdict));
    const { guard } = makeGuard({}, fetchMock as unknown as typeof fetch);

    await guard.evaluate({ toolName: "run_in_terminal", toolArgs: { command: "npm test" } });
    await guard.evaluate({ toolName: "run_in_terminal", toolArgs: { command: "npm test" } });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("evaluates read-only tools in all mode", async () => {
    const fetchMock = vi.fn(async () => chatResponse(allowVerdict));
    const { guard } = makeGuard({ GUARD_MODE: "all" }, fetchMock as unknown as typeof fetch);

    const result = await guard.evaluate({ toolName: "read_file", toolArgs: { path: "a.ts" } });
    expect(result.source).toBe("model");
  });

  it("guards tools added through GUARDED_TOOLS", async () => {
    const fetchMock = vi.fn(async () => chatResponse(allowVerdict));
    const { guard } = makeGuard(
      { GUARDED_TOOLS: "read,terminal", SKIPPED_TOOLS: "search" },
      fetchMock as unknown as typeof fetch,
    );

    const result = await guard.evaluate({ toolName: "read_file", toolArgs: { path: "a.ts" } });
    expect(result.source).toBe("model");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("skips tools added through SKIPPED_TOOLS", async () => {
    const fetchMock = vi.fn(async () => chatResponse(allowVerdict));
    const { guard } = makeGuard(
      { GUARDED_TOOLS: "read", SKIPPED_TOOLS: "terminal,edit,create,delete,web_fetch" },
      fetchMock as unknown as typeof fetch,
    );

    const result = await guard.evaluate({ toolName: "run_in_terminal", toolArgs: { command: "ls" } });
    expect(result.decision).toBe("ALLOW");
    expect(result.source).toBe("policy");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Guard.policy", () => {
  it("describes the guard scope", () => {
    const { guard } = makeGuard();
    const policy = guard.policy();
    expect(policy.mode).toBe("write_only");
    expect(policy.guarded_tools).toContain("terminal");
    expect(policy.skipped_tools).toContain("read");
    expect(policy.instructions).toContain("evaluate_tool_call");
  });

  it("reflects configured tool lists", () => {
    const { guard } = makeGuard({ GUARDED_TOOLS: "read,mcp", SKIPPED_TOOLS: "terminal" });
    const policy = guard.policy();
    expect(policy.guarded_tools).toEqual(["read", "mcp"]);
    expect(policy.skipped_tools).toEqual(["terminal"]);
  });
});
