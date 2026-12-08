import { describe, expect, it } from "vitest";
import { buildDecisionsRequest, buildMessages, buildUserPrompt, SYSTEM_PROMPT, VERDICT_JSON_SCHEMA } from "../src/prompt.js";

describe("buildUserPrompt", () => {
  it("includes the tool name, normalized tool, and arguments", () => {
    const prompt = buildUserPrompt({
      toolName: "run_in_terminal",
      canonicalTool: "terminal",
      toolArgs: { command: "rm -rf build" },
      intent: "clean the build output",
      cwd: "/repo",
    });

    expect(prompt).toContain("tool: run_in_terminal");
    expect(prompt).toContain("normalized_tool: terminal");
    expect(prompt).toContain("rm -rf build");
    expect(prompt).toContain("stated_intent: clean the build output");
    expect(prompt).toContain("cwd: /repo");
  });

  it("omits optional fields when absent", () => {
    const prompt = buildUserPrompt({ toolName: "delete_file", canonicalTool: "delete", toolArgs: undefined });
    expect(prompt).not.toContain("stated_intent");
    expect(prompt).not.toContain("cwd:");
    expect(prompt).toContain("arguments:\n(none)");
  });

  it("truncates very large arguments", () => {
    const prompt = buildUserPrompt({
      toolName: "create_file",
      canonicalTool: "create",
      toolArgs: { content: "x".repeat(20_000) },
    });
    expect(prompt).toContain("[truncated");
    expect(prompt.length).toBeLessThan(12_000);
  });
});

describe("buildMessages", () => {
  it("returns a system and a user message", () => {
    const messages = buildMessages({ toolName: "run_in_terminal", canonicalTool: "terminal", toolArgs: {} });
    expect(messages.map((message) => message.role)).toEqual(["system", "user"]);
  });
});

describe("buildDecisionsRequest", () => {
  it("sends the policy and the tool call as one string input", () => {
    const request = buildDecisionsRequest({
      toolName: "run_in_terminal",
      canonicalTool: "terminal",
      toolArgs: { command: "npm test" },
    });

    expect(typeof request.input).toBe("string");
    expect(request.input).toContain(SYSTEM_PROMPT);
    expect(request.input).toContain("tool: run_in_terminal");
    expect(request.questions.map((question) => question.name)).toEqual(["decision", "risk"]);
  });
});

describe("VERDICT_JSON_SCHEMA", () => {
  it("requires the verdict fields and constrains the decision enum", () => {
    expect(VERDICT_JSON_SCHEMA.required).toEqual(["decision", "reason", "confidence", "risk", "categories"]);
    expect(VERDICT_JSON_SCHEMA.properties.decision.enum).toEqual(["ALLOW", "ASK_USER", "DENY"]);
  });
});
