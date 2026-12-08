import { describe, expect, it } from "vitest";
import { isMutating, normalizeToolName, requiresEvaluation } from "../src/tools.js";

describe("normalizeToolName", () => {
  it("maps VS Code Copilot tool names", () => {
    expect(normalizeToolName("run_in_terminal")).toBe("terminal");
    expect(normalizeToolName("apply_patch")).toBe("edit");
    expect(normalizeToolName("create_file")).toBe("create");
    expect(normalizeToolName("fetch_webpage")).toBe("web_fetch");
    expect(normalizeToolName("grep_search")).toBe("search");
  });

  it("maps Claude tool names", () => {
    expect(normalizeToolName("Bash")).toBe("terminal");
    expect(normalizeToolName("Edit")).toBe("edit");
    expect(normalizeToolName("Write")).toBe("edit");
    expect(normalizeToolName("Read")).toBe("read");
    expect(normalizeToolName("WebFetch")).toBe("web_fetch");
  });

  it("is case and separator insensitive", () => {
    expect(normalizeToolName("Run-In-Terminal")).toBe("terminal");
    expect(normalizeToolName("  RUN_IN_TERMINAL  ")).toBe("terminal");
  });

  it("treats namespaced MCP tools as mcp", () => {
    expect(normalizeToolName("mcp__github__create_issue")).toBe("mcp");
    expect(normalizeToolName("github/create_issue")).toBe("mcp");
  });

  it("falls back to other for unknown names", () => {
    expect(normalizeToolName("some_unknown_tool")).toBe("other");
  });
});

describe("guard scope", () => {
  it("marks mutating tools", () => {
    for (const name of ["run_in_terminal", "apply_patch", "create_file", "delete_file", "fetch_webpage"]) {
      expect(isMutating(normalizeToolName(name))).toBe(true);
    }
  });

  it("skips read-only tools in write_only mode", () => {
    expect(requiresEvaluation(normalizeToolName("read_file"), "write_only")).toBe(false);
    expect(requiresEvaluation(normalizeToolName("grep_search"), "write_only")).toBe(false);
    expect(requiresEvaluation(normalizeToolName("run_in_terminal"), "write_only")).toBe(true);
  });

  it("evaluates everything in all mode", () => {
    expect(requiresEvaluation(normalizeToolName("read_file"), "all")).toBe(true);
  });
});
