import { describe, expect, it } from "vitest";
import { API_PATHS, ConfigError, loadConfig } from "../src/config.js";

const base = {
  DECISION_BASE_URL: "http://127.0.0.1:4000/v1",
  DECISION_API_KEY: "sk-test",
  DECISION_MODEL: "system-one",
};

describe("loadConfig", () => {
  it("applies defaults", () => {
    const config = loadConfig({ ...base });
    expect(config.baseUrl).toBe("http://127.0.0.1:4000/v1");
    expect(config.apiType).toBe("systemone");
    expect(config.model).toBe("system-one");
    expect(config.escalation).toBe(false);
    expect(config.timeoutMs).toBe(10_000);
    expect(config.maxRetries).toBe(2);
    expect(config.failureMode).toBe("ask_user");
    expect(config.guardMode).toBe("write_only");
  });

  it("strips trailing slashes from DECISION_BASE_URL", () => {
    expect(loadConfig({ ...base, DECISION_BASE_URL: "http://host/v1///" }).baseUrl).toBe("http://host/v1");
  });

  it("requires DECISION_BASE_URL", () => {
    expect(() => loadConfig({ DECISION_API_KEY: "sk-test", DECISION_MODEL: "m" })).toThrow(ConfigError);
  });

  it("requires DECISION_API_KEY", () => {
    expect(() => loadConfig({ DECISION_BASE_URL: "http://host/v1", DECISION_MODEL: "m" })).toThrow(ConfigError);
  });

  it("requires DECISION_MODEL", () => {
    expect(() => loadConfig({ DECISION_BASE_URL: "http://host/v1", DECISION_API_KEY: "sk-test" })).toThrow(
      ConfigError,
    );
  });

  it("rejects a non-http DECISION_BASE_URL", () => {
    expect(() => loadConfig({ ...base, DECISION_BASE_URL: "ftp://host/v1" })).toThrow(ConfigError);
  });

  it("parses booleans and enums", () => {
    const config = loadConfig({
      ...base,
      DECISION_ESCALATION: "on",
      DECISION_API_TYPE: "decisions",
      DECISION_FAILURE_MODE: "deny",
      GUARD_MODE: "all",
    });
    expect(config.escalation).toBe(true);
    expect(config.apiType).toBe("decisions");
    expect(config.failureMode).toBe("deny");
    expect(config.guardMode).toBe("all");
  });

  it("normalizes legacy DECISION_API_TYPE values", () => {
    expect(loadConfig({ ...base, DECISION_API_TYPE: "system-one" }).apiType).toBe("systemone");
    expect(loadConfig({ ...base, DECISION_API_TYPE: "decision" }).apiType).toBe("decisions");
  });

  it("keeps DECISION_MODEL as an arbitrary model name", () => {
    expect(loadConfig({ ...base, DECISION_MODEL: "gpt-4o-mini" }).model).toBe("gpt-4o-mini");
  });

  it("rejects unknown enum values", () => {
    expect(() => loadConfig({ ...base, DECISION_API_TYPE: "gpt" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, GUARD_MODE: "sometimes" })).toThrow(ConfigError);
  });

  it("converts seconds to milliseconds", () => {
    const config = loadConfig({ ...base, DECISION_TIMEOUT_SECONDS: "2.5", DECISION_CACHE_TTL_SECONDS: "30" });
    expect(config.timeoutMs).toBe(2_500);
    expect(config.cacheTtlMs).toBe(30_000);
  });

  it("maps each API type to its gateway path", () => {
    expect(API_PATHS["systemone"]).toBe("systemone");
    expect(API_PATHS["decisions"]).toBe("decisions");
  });

  it("defaults the guarded and skipped tool lists", () => {
    const config = loadConfig({ ...base });
    expect(config.guardedTools).toEqual(["terminal", "edit", "create", "delete", "web_fetch"]);
    expect(config.skippedTools).toEqual([
      "read",
      "search",
      "list",
      "ask_user",
      "todo",
      "task",
      "web_search",
      "other",
    ]);
  });

  it("parses GUARDED_TOOLS and SKIPPED_TOOLS", () => {
    const config = loadConfig({
      ...base,
      GUARDED_TOOLS: " terminal , mcp ,terminal ",
      SKIPPED_TOOLS: "read,web_search",
    });
    expect(config.guardedTools).toEqual(["terminal", "mcp"]);
    expect(config.skippedTools).toEqual(["read", "web_search"]);
  });

  it("normalizes tool aliases in GUARDED_TOOLS and SKIPPED_TOOLS", () => {
    const config = loadConfig({
      ...base,
      GUARDED_TOOLS: "run_in_terminal,apply_patch",
      SKIPPED_TOOLS: "read_file,grep_search",
    });
    expect(config.guardedTools).toEqual(["terminal", "edit"]);
    expect(config.skippedTools).toEqual(["read", "search"]);
  });

  it("rejects unknown or empty tool lists", () => {
    expect(() => loadConfig({ ...base, GUARDED_TOOLS: "terminal,rm_rf" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, SKIPPED_TOOLS: " , " })).toThrow(ConfigError);
  });

  it("rejects a tool listed as both guarded and skipped", () => {
    expect(() => loadConfig({ ...base, GUARDED_TOOLS: "terminal,read", SKIPPED_TOOLS: "read" })).toThrow(
      ConfigError,
    );
  });
});
