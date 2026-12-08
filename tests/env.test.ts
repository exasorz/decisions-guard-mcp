import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadDotEnv } from "../src/env.js";

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "decisions-guard-env-"));
  path = join(dir, ".env");
  delete process.env["DG_TEST_A"];
  delete process.env["DG_TEST_B"];
  delete process.env["DG_TEST_C"];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env["DG_TEST_A"];
  delete process.env["DG_TEST_B"];
  delete process.env["DG_TEST_C"];
});

describe("loadDotEnv", () => {
  it("does nothing when the file is missing", () => {
    expect(() => loadDotEnv(join(dir, "missing.env"))).not.toThrow();
  });

  it("reads plain key=value pairs", () => {
    writeFileSync(path, "DG_TEST_A=one\nDG_TEST_B=two\n");
    loadDotEnv(path);
    expect(process.env["DG_TEST_A"]).toBe("one");
    expect(process.env["DG_TEST_B"]).toBe("two");
  });

  it("ignores comments and blank lines", () => {
    writeFileSync(path, "# comment\n\nDG_TEST_A=one\n");
    loadDotEnv(path);
    expect(process.env["DG_TEST_A"]).toBe("one");
  });

  it("strips surrounding quotes", () => {
    writeFileSync(path, 'DG_TEST_A="quoted value"\nDG_TEST_B=\'single\'\n');
    loadDotEnv(path);
    expect(process.env["DG_TEST_A"]).toBe("quoted value");
    expect(process.env["DG_TEST_B"]).toBe("single");
  });

  it("strips trailing inline comments on unquoted values", () => {
    writeFileSync(path, "DG_TEST_A=one # note\n");
    loadDotEnv(path);
    expect(process.env["DG_TEST_A"]).toBe("one");
  });

  it("keeps a real environment variable", () => {
    process.env["DG_TEST_A"] = "from-shell";
    writeFileSync(path, "DG_TEST_A=from-file\n");
    loadDotEnv(path);
    expect(process.env["DG_TEST_A"]).toBe("from-shell");
  });

  it("fills a variable that the client passed as an empty string", () => {
    process.env["DG_TEST_A"] = "";
    writeFileSync(path, "DG_TEST_A=from-file\n");
    loadDotEnv(path);
    expect(process.env["DG_TEST_A"]).toBe("from-file");
  });

  it("supports the export prefix", () => {
    writeFileSync(path, "export DG_TEST_A=one\n");
    loadDotEnv(path);
    expect(process.env["DG_TEST_A"]).toBe("one");
  });
});
