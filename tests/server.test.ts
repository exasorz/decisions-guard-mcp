import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DecisionClient } from "../src/client.js";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";

function chatResponse(verdict: unknown): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify(verdict) } }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const denyVerdict = {
  decision: "DENY",
  reason: "Deletes files outside the workspace.",
  confidence: 0.97,
  risk: "critical",
  categories: ["destructive", "outside-workspace"],
};

async function connect(fetchImpl: typeof fetch) {
  const config = loadConfig({
    DECISION_BASE_URL: "http://guard.test/v1",
    DECISION_API_KEY: "sk-test",
    DECISION_MODEL: "system-one",
    DECISION_MAX_RETRIES: "0",
    GUARD_AUDIT_LOG: "logs/test-audit.jsonl",
  });
  const server = createServer({ config, client: new DecisionClient(config, fetchImpl) });
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, server };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MCP server", () => {
  it("lists the guard tools", async () => {
    const { client, server } = await connect(vi.fn() as unknown as typeof fetch);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        "evaluate_command",
        "evaluate_tool_call",
        "get_guard_policy",
        "health_check",
      ]);
      const evaluate = tools.find((tool) => tool.name === "evaluate_tool_call");
      expect(evaluate?.outputSchema).toBeDefined();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("returns a structured verdict from evaluate_tool_call", async () => {
    const fetchMock = vi.fn(async () => chatResponse(denyVerdict));
    const { client, server } = await connect(fetchMock as unknown as typeof fetch);
    try {
      const result = await client.callTool({
        name: "evaluate_tool_call",
        arguments: { tool_name: "delete_file", tool_args: { path: "/etc/passwd" }, intent: "cleanup" },
      });

      const structured = result.structuredContent as Record<string, unknown>;
      expect(structured["decision"]).toBe("DENY");
      expect(structured["tool"]).toBe("delete");
      expect(structured["raw_tool_name"]).toBe("delete_file");
      expect(structured["source"]).toBe("model");
      expect(result.isError).toBeFalsy();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("wraps terminal commands through evaluate_command", async () => {
    const fetchMock = vi.fn(async () => chatResponse({ ...denyVerdict, decision: "ASK_USER", risk: "high" }));
    const { client, server } = await connect(fetchMock as unknown as typeof fetch);
    try {
      const result = await client.callTool({
        name: "evaluate_command",
        arguments: { command: "git push --force", cwd: "/repo" },
      });

      const structured = result.structuredContent as Record<string, unknown>;
      expect(structured["decision"]).toBe("ASK_USER");
      expect(structured["tool"]).toBe("terminal");

      const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(String(init.body)).toContain("git push --force");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("exposes the guard policy", async () => {
    const { client, server } = await connect(vi.fn() as unknown as typeof fetch);
    try {
      const result = await client.callTool({ name: "get_guard_policy", arguments: {} });
      const structured = result.structuredContent as Record<string, unknown>;
      expect(structured["mode"]).toBe("write_only");
      expect(structured["failure_mode"]).toBe("ask_user");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("reports health from the Decisions API probe", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    const { client, server } = await connect(fetchMock as unknown as typeof fetch);
    try {
      const result = await client.callTool({ name: "health_check", arguments: {} });
      const structured = result.structuredContent as Record<string, unknown>;
      expect(structured["status"]).toBe("ok");
      expect(structured["reachable"]).toBe(true);
      expect(structured["api_key_configured"]).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
