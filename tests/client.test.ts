import { afterEach, describe, expect, it, vi } from "vitest";
import { DecisionApiError, DecisionClient, extractJsonObject } from "../src/client.js";
import { buildDecisionsRequest, buildSystemOneRequest } from "../src/prompt.js";
import { loadConfig } from "../src/config.js";
import type { PromptInput } from "../src/prompt.js";

const input: PromptInput = {
  toolName: "run_in_terminal",
  canonicalTool: "terminal",
  toolArgs: { command: "npm test" },
};

function config(overrides: Record<string, string> = {}) {
  return loadConfig({
    DECISION_BASE_URL: "http://guard.test/v1",
    DECISION_API_KEY: "sk-test",
    DECISION_MODEL: "system-one",
    DECISION_MAX_RETRIES: "0",
    ...overrides,
  });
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("extractJsonObject", () => {
  it("parses bare JSON", () => {
    expect(extractJsonObject('{"decision":"ALLOW"}')).toEqual({ decision: "ALLOW" });
  });

  it("parses fenced JSON", () => {
    expect(extractJsonObject('```json\n{"decision":"DENY"}\n```')).toEqual({ decision: "DENY" });
  });

  it("parses JSON embedded in prose", () => {
    expect(extractJsonObject('Sure. {"decision":"ASK_USER"} Hope that helps.')).toEqual({ decision: "ASK_USER" });
  });

  it("throws when no JSON is present", () => {
    expect(() => extractJsonObject("no json here")).toThrow(DecisionApiError);
  });
});

describe("DecisionClient.decide", () => {
  it("posts a LiteLLM System One request and translates named answers", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          model: "jev",
          answers: {
            verdict: { type: "choice", choice: "ALLOW", confidence: 0.94, probabilities: { ALLOW: 0.94, ASK_USER: 0.04, DENY: 0.02 } },
            risk: { type: "choice", choice: "low", confidence: 0.9, probabilities: { low: 0.9, medium: 0.07, high: 0.02, critical: 0.01 } },
          },
        }),
      ),
    );
    const client = new DecisionClient(config(), fetchMock as unknown as typeof fetch);

    const response = await client.decide({ input });

    expect(response.verdict).toMatchObject({ decision: "ALLOW", confidence: 0.94, risk: "low" });
    expect(response.verdict.reason).toContain("routine and in scope");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://guard.test/v1/systemone");
    expect((init.headers as Record<string, string>)["authorization"]).toBe("Bearer sk-test");
    expect(JSON.parse(String(init.body))).toEqual({ model: "system-one", ...buildSystemOneRequest(input) });
  });

  it("posts an OpenAI-format decisions request and translates its answers", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          model: "gemini-decision",
          answers: [
            { type: "choice", name: "decision", choice: "ASK_USER", confidence: 0.81, probabilities: [{ value: "ALLOW", probability: 0.1 }, { value: "ASK_USER", probability: 0.81 }, { value: "DENY", probability: 0.09 }] },
            { type: "choice", name: "risk", choice: "high", confidence: 0.8, probabilities: [] },
          ],
        }),
      ),
    );
    const client = new DecisionClient(config({ DECISION_API_TYPE: "decisions" }), fetchMock as unknown as typeof fetch);

    const response = await client.decide({ input });

    expect(response.verdict).toMatchObject({ decision: "ASK_USER", confidence: 0.81, risk: "high" });
    expect(response.verdict.reason).toContain("confirm before proceeding");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://guard.test/v1/decisions");
    expect(JSON.parse(String(init.body))).toEqual({
      model: "system-one",
      ...buildDecisionsRequest(input),
      temperature: 0,
      max_tokens: 512,
    });
  });

  it("sends DECISION_MODEL as the model name and DECISION_API_TYPE as the endpoint", async () => {
    const fetchMock = vi.fn(async () => chatResponse(allowVerdict));
    const client = new DecisionClient(
      config({ DECISION_MODEL: "guard-small", DECISION_API_TYPE: "decisions" }),
      fetchMock as unknown as typeof fetch,
    );

    const response = await client.decide({ input });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://guard.test/v1/decisions");
    expect((JSON.parse(String(init.body)) as Record<string, unknown>)["model"]).toBe("guard-small");
    expect(response.model).toBe("guard-small");
  });

  it("lets a single call override the endpoint", async () => {
    const fetchMock = vi.fn(async () => chatResponse(allowVerdict));
    const client = new DecisionClient(config(), fetchMock as unknown as typeof fetch);

    await client.decide({ input, apiType: "decisions" });

    const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://guard.test/v1/decisions");
  });

  it("sends a LiteLLM decisions request without chat-completion response_format", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body["input"]).toBeDefined();
      expect(body["questions"]).toBeDefined();
      expect(body["response_format"]).toBeUndefined();
      return new Response(
        JSON.stringify({
          answers: [
            { type: "choice", name: "decision", choice: "ALLOW", confidence: 0.91, probabilities: [] },
            { type: "choice", name: "risk", choice: "low", confidence: 0.9, probabilities: [] },
          ],
        }),
      );
    });
    const client = new DecisionClient(config({ DECISION_API_TYPE: "decisions" }), fetchMock as unknown as typeof fetch);

    const response = await client.decide({ input });

    expect(response.verdict.decision).toBe("ALLOW");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("accepts a flat verdict body", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(allowVerdict), { status: 200 }));
    const client = new DecisionClient(config(), fetchMock as unknown as typeof fetch);

    const response = await client.decide({ input });
    expect(response.verdict.decision).toBe("ALLOW");
  });

  it("normalizes lowercase decisions", async () => {
    const fetchMock = vi.fn(async () => chatResponse({ ...allowVerdict, decision: "deny", risk: "HIGH" }));
    const client = new DecisionClient(config(), fetchMock as unknown as typeof fetch);

    const response = await client.decide({ input });
    expect(response.verdict.decision).toBe("DENY");
    expect(response.verdict.risk).toBe("high");
  });

  it("escalates low-confidence verdicts to /decisions", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/systemone")) {
        return chatResponse({ ...allowVerdict, confidence: 0.2 });
      }
      return chatResponse({ ...allowVerdict, decision: "ASK_USER", confidence: 0.95 });
    });
    const client = new DecisionClient(
      config({ DECISION_ESCALATION: "on", DECISION_ESCALATE_CONFIDENCE: "0.6" }),
      fetchMock as unknown as typeof fetch,
    );

    const response = await client.decide({ input });

    expect(response.verdict.decision).toBe("ASK_USER");
    expect(response.model).toBe("system-one");
    expect(response.escalated).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not escalate when confidence is high", async () => {
    const fetchMock = vi.fn(async () => chatResponse(allowVerdict));
    const client = new DecisionClient(
      config({ DECISION_ESCALATION: "on" }),
      fetchMock as unknown as typeof fetch,
    );

    await client.decide({ input });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws on a non-retryable HTTP error", async () => {
    const fetchMock = vi.fn(async () => new Response("unauthorized", { status: 401 }));
    const client = new DecisionClient(config(), fetchMock as unknown as typeof fetch);

    await expect(client.decide({ input })).rejects.toThrow(DecisionApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries retryable HTTP errors", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return calls === 1 ? new Response("busy", { status: 503 }) : chatResponse(allowVerdict);
    });
    const client = new DecisionClient(
      config({ DECISION_MAX_RETRIES: "1" }),
      fetchMock as unknown as typeof fetch,
    );

    const response = await client.decide({ input });
    expect(response.verdict.decision).toBe("ALLOW");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("times out and reports a DecisionApiError", async () => {
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );
    const client = new DecisionClient(
      config({ DECISION_TIMEOUT_SECONDS: "0.1" }),
      fetchMock as unknown as typeof fetch,
    );

    await expect(client.decide({ input })).rejects.toThrow(/timed out/);
  });
});

describe("DecisionClient.probe", () => {
  it("reports reachable when /models succeeds", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    const client = new DecisionClient(config(), fetchMock as unknown as typeof fetch);

    const probe = await client.probe();
    expect(probe.reachable).toBe(true);
    expect(probe.latencyMs).not.toBeNull();
  });

  it("reports unreachable on network failure", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const client = new DecisionClient(config(), fetchMock as unknown as typeof fetch);

    const probe = await client.probe();
    expect(probe.reachable).toBe(false);
    expect(probe.detail).toContain("ECONNREFUSED");
  });
});
