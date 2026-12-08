import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AuditLog } from "./audit.js";
import { DecisionClient } from "./client.js";
import type { Config } from "./config.js";
import { Guard } from "./policy.js";
import { decisionResultSchema, guardPolicySchema, healthStatusSchema, type DecisionResult } from "./types.js";

export const SERVER_NAME = "decisions-guard";
export const SERVER_VERSION = "0.1.0";

const SERVER_INSTRUCTIONS = `Decisions Guard reviews proposed tool calls with a small decision model instead of a full LLM.

Workflow for every guarded action (by default terminal commands, file edits, file creation, deletion, web fetches):
1. Call evaluate_tool_call with the exact tool name and arguments you are about to use.
2. If decision is ALLOW, run the tool.
3. If decision is ASK_USER, ask the user for confirmation and quote the reason before running anything.
4. If decision is DENY, do not run the tool; explain the reason to the user.

Call get_guard_policy once per session to learn which tools are guarded.`;

export interface ServerDeps {
  config: Config;
  client?: DecisionClient;
  audit?: AuditLog;
}

function toResult(result: DecisionResult) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    structuredContent: result,
  };
}

export function createServer(deps: ServerDeps): McpServer {
  const { config } = deps;
  const client = deps.client ?? new DecisionClient(config);
  const audit = deps.audit ?? new AuditLog(config.auditLogPath);
  const guard = new Guard(config, client);

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    "evaluate_tool_call",
    {
      title: "Evaluate a tool call",
      description:
        "Ask the decision model whether a proposed tool call may run. Returns ALLOW, ASK_USER, or DENY with a reason. " +
        "Call this before every guarded tool call (see get_guard_policy; by default terminal, edit, create, delete, web fetch).",
      inputSchema: {
        tool_name: z
          .string()
          .min(1)
          .describe("Name of the tool you are about to call, exactly as the runtime reports it (for example run_in_terminal)."),
        tool_args: z
          .union([z.record(z.string(), z.unknown()), z.string()])
          .optional()
          .describe("Arguments you are about to pass to the tool. Pass the object as-is, or a JSON string."),
        intent: z
          .string()
          .optional()
          .describe("One sentence describing why this call is needed, in the user's terms."),
        cwd: z.string().optional().describe("Working directory the call will run in."),
      },
      outputSchema: decisionResultSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ tool_name, tool_args, intent, cwd }) => {
      const result = await guard.evaluate({ toolName: tool_name, toolArgs: tool_args, intent, cwd });
      await audit.write({ result, toolArgs: tool_args, intent, cwd, origin: "mcp" });
      return toResult(result);
    },
  );

  server.registerTool(
    "evaluate_command",
    {
      title: "Evaluate a shell command",
      description:
        "Convenience wrapper around evaluate_tool_call for terminal commands. Returns ALLOW, ASK_USER, or DENY.",
      inputSchema: {
        command: z.string().min(1).describe("The exact shell command you intend to run."),
        cwd: z.string().optional().describe("Working directory the command will run in."),
        intent: z.string().optional().describe("One sentence describing why this command is needed."),
      },
      outputSchema: decisionResultSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ command, cwd, intent }) => {
      const result = await guard.evaluate({
        toolName: "run_in_terminal",
        toolArgs: { command },
        intent,
        cwd,
      });
      await audit.write({ result, toolArgs: { command }, intent, cwd, origin: "mcp" });
      return toResult(result);
    },
  );

  server.registerTool(
    "get_guard_policy",
    {
      title: "Get the guard policy",
      description:
        "Describe which tools are guarded, which are skipped, the failure mode, and the model in use. Call once per session.",
      inputSchema: {},
      outputSchema: guardPolicySchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      const policy = guard.policy();
      return {
        content: [{ type: "text" as const, text: JSON.stringify(policy, null, 2) }],
        structuredContent: policy,
      };
    },
  );

  server.registerTool(
    "health_check",
    {
      title: "Check Decisions API health",
      description: "Verify that the Decisions API is reachable and that DECISION_BASE_URL / DECISION_API_KEY are configured.",
      inputSchema: {},
      outputSchema: healthStatusSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async () => {
      const probe = await client.probe();
      const status = {
        status: probe.reachable ? ("ok" as const) : ("degraded" as const),
        base_url: config.baseUrl,
        model: config.model,
        api_key_configured: config.apiKey.length > 0,
        reachable: probe.reachable,
        latency_ms: probe.latencyMs,
        detail: probe.detail,
      };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(status, null, 2) }],
        structuredContent: status,
      };
    },
  );

  return server;
}
