import { API_PATHS, type Config, type DecisionApiType } from "./config.js";
import {
  buildDecisionsRequest,
  buildMessages,
  buildSystemOneRequest,
  explainVerdict,
  type PromptInput,
} from "./prompt.js";
import { verdictSchema, type Verdict } from "./types.js";

export interface DecisionRequest {
  input: PromptInput;
  /** Overrides the configured endpoint for this single call. */
  apiType?: DecisionApiType;
}

export interface DecisionResponse {
  verdict: Verdict;
  model: string;
  latencyMs: number;
  escalated: boolean;
}

export class DecisionApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "DecisionApiError";
  }
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Pulls the first JSON object out of a model reply that may be fenced or chatty. */
export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const candidates: string[] = [trimmed];

  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1] !== undefined) candidates.push(fenced[1].trim());

  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(trimmed.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try the next candidate
    }
  }
  throw new DecisionApiError(`Decision model did not return JSON: ${trimmed.slice(0, 300)}`);
}

function coerceVerdict(payload: unknown): Verdict {
  if (payload === null || typeof payload !== "object") {
    throw new DecisionApiError("Decision payload is not an object.");
  }
  const record = payload as Record<string, unknown>;

  // Accept a nested `verdict`/`result` wrapper as well as a flat object.
  const nested = record["verdict"] ?? record["result"];
  const source = nested !== null && typeof nested === "object" ? (nested as Record<string, unknown>) : record;

  const decision = typeof source["decision"] === "string" ? source["decision"].trim().toUpperCase() : undefined;
  const parsed = verdictSchema.safeParse({
    decision,
    reason: typeof source["reason"] === "string" ? source["reason"] : "",
    confidence: typeof source["confidence"] === "number" ? source["confidence"] : 0.5,
    risk: typeof source["risk"] === "string" ? source["risk"].toLowerCase() : "medium",
    categories: Array.isArray(source["categories"])
      ? source["categories"].filter((item): item is string => typeof item === "string")
      : [],
  });

  if (!parsed.success) {
    throw new DecisionApiError(`Decision payload failed validation: ${parsed.error.message}`);
  }
  return parsed.data;
}

function maxProbability(probabilities: unknown): number {
  if (Array.isArray(probabilities)) {
    return Math.max(
      0,
      ...probabilities.map((entry) => {
        if (entry === null || typeof entry !== "object") return 0;
        const probability = (entry as Record<string, unknown>)["probability"];
        return typeof probability === "number" ? probability : 0;
      }),
    );
  }
  if (probabilities !== null && typeof probabilities === "object") {
    const values = Object.values(probabilities as Record<string, unknown>);
    return Math.max(0, ...values.filter((value): value is number => typeof value === "number"));
  }
  return 0.5;
}

function readMessageContent(body: unknown, apiType: DecisionApiType): string {
  if (body === null || typeof body !== "object") {
    throw new DecisionApiError("Decisions API returned a non-object body.");
  }
  const record = body as Record<string, unknown>;

  if (apiType === "decisions" && Array.isArray(record["answers"])) {
    const answers = record["answers"] as Array<Record<string, unknown>>;
    const byName = new Map(answers.filter((answer) => typeof answer["name"] === "string").map((answer) => [answer["name"], answer]));
    const decisionAnswer = byName.get("decision");
    const decision = decisionAnswer?.["choice"];
    const risk = byName.get("risk")?.["choice"];
    if (typeof decision === "string" && decisionAnswer !== undefined) {
      const confidence =
        typeof decisionAnswer["confidence"] === "number"
          ? decisionAnswer["confidence"]
          : maxProbability(decisionAnswer["probabilities"]);
      const normalizedRisk = typeof risk === "string" ? risk.toLowerCase() : "medium";
      return JSON.stringify({
        decision,
        reason: explainVerdict(decision, normalizedRisk),
        confidence,
        risk: normalizedRisk,
        categories: normalizedRisk === "critical" ? ["destructive"] : [],
      });
    }
    throw new DecisionApiError("Decisions API response did not include a named decision answer.");
  }

  if (apiType === "systemone" && record["answers"] !== null && typeof record["answers"] === "object") {
    const answers = record["answers"] as Record<string, Record<string, unknown>>;
    const decisionAnswer = answers["verdict"];
    const decision = decisionAnswer?.["choice"];
    const risk = answers["risk"]?.["choice"];
    if (typeof decision === "string" && decisionAnswer !== undefined) {
      const confidence =
        typeof decisionAnswer["confidence"] === "number"
          ? decisionAnswer["confidence"]
          : maxProbability(decisionAnswer["probabilities"]);
      const normalizedRisk = typeof risk === "string" ? risk.toLowerCase() : "medium";
      return JSON.stringify({
        decision,
        reason: explainVerdict(decision, normalizedRisk),
        confidence,
        risk: normalizedRisk,
        categories: normalizedRisk === "critical" ? ["destructive"] : [],
      });
    }
    throw new DecisionApiError("System One response did not include the named verdict answer.");
  }

  const choices = record["choices"];
  if (Array.isArray(choices) && choices.length > 0) {
    const choice = choices[0] as Record<string, unknown> | undefined;
    const message = choice?.["message"] as Record<string, unknown> | undefined;
    const content = message?.["content"];
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      const text = content
        .map((part) => (part !== null && typeof part === "object" ? (part as Record<string, unknown>)["text"] : undefined))
        .filter((part): part is string => typeof part === "string")
        .join("");
      if (text !== "") return text;
    }
    const toolCall = (message?.["tool_calls"] as Array<Record<string, unknown>> | undefined)?.[0];
    const args = (toolCall?.["function"] as Record<string, unknown> | undefined)?.["arguments"];
    if (typeof args === "string") return args;
  }

  // Some gateways answer with the verdict object directly.
  if (typeof record["decision"] === "string") return JSON.stringify(record);

  throw new DecisionApiError("Decisions API response contained no message content.");
}

export class DecisionClient {
  constructor(
    private readonly config: Config,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private endpoint(apiType: DecisionApiType): string {
    return `${this.config.baseUrl}/${API_PATHS[apiType]}`;
  }

  private buildBody(input: PromptInput, apiType: DecisionApiType): string {
    const body: Record<string, unknown> =
      apiType === "systemone"
        ? { model: this.config.model, ...buildSystemOneRequest(input) }
        : {
            model: this.config.model,
            ...buildDecisionsRequest(input),
          };
    if (apiType === "decisions") {
      body["temperature"] = 0;
      body["max_tokens"] = 512;
    }
    return JSON.stringify(body);
  }

  private async postOnce(
    input: PromptInput,
    apiType: DecisionApiType,
    signal: AbortSignal,
  ): Promise<Response> {
    return this.fetchImpl(this.endpoint(apiType), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.config.apiKey}`,
      },
      body: this.buildBody(input, apiType),
      signal,
    });
  }

  private async request(
    input: PromptInput,
    apiType: DecisionApiType,
  ): Promise<{ verdict: Verdict; latencyMs: number }> {
    const startedAt = Date.now();
    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.config.maxRetries; attempt += 1) {
      if (attempt > 0) await sleep(Math.min(250 * 2 ** (attempt - 1), 2_000));

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
      try {
        let response = await this.postOnce(input, apiType, controller.signal);

        // Gateways that do not implement json_schema reject the request outright.
        if (apiType === "decisions" && (response.status === 400 || response.status === 422)) {
          const detail = await response.text();
          throw new DecisionApiError(`Decisions API rejected the request: ${detail.slice(0, 300)}`, response.status);
        }

        if (!response.ok) {
          const detail = await response.text();
          const error = new DecisionApiError(
            `Decisions API returned ${response.status}: ${detail.slice(0, 300)}`,
            response.status,
          );
          if (RETRYABLE_STATUS.has(response.status) && attempt < this.config.maxRetries) {
            lastError = error;
            continue;
          }
          throw error;
        }

        const body: unknown = await response.json();
        const verdict = coerceVerdict(extractJsonObject(readMessageContent(body, apiType)));
        return { verdict, latencyMs: Date.now() - startedAt };
      } catch (error) {
        // A timeout is not retried: the caller (MCP tool or hook) has its own deadline.
        if (error instanceof Error && error.name === "AbortError") {
          throw new DecisionApiError(`Decisions API timed out after ${this.config.timeoutMs}ms`);
        }
        if (
          error instanceof DecisionApiError &&
          error.status !== undefined &&
          !RETRYABLE_STATUS.has(error.status)
        ) {
          throw error;
        }
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt >= this.config.maxRetries) break;
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new DecisionApiError("Decisions API request failed.");
  }

  /** Runs the primary verdict and, when configured, a low-confidence escalation. */
  async decide(request: DecisionRequest): Promise<DecisionResponse> {
    const input = request.input;
    const primaryType = request.apiType ?? this.config.apiType;
    const primary = await this.request(input, primaryType);

    if (
      this.config.escalation &&
      primaryType === "systemone" &&
      primary.verdict.confidence < this.config.escalateConfidence
    ) {
      const escalated = await this.request(input, "decisions");
      return {
        verdict: escalated.verdict,
        model: this.config.model,
        latencyMs: primary.latencyMs + escalated.latencyMs,
        escalated: true,
      };
    }

    return {
      verdict: primary.verdict,
      model: this.config.model,
      latencyMs: primary.latencyMs,
      escalated: false,
    };
  }

  /** Cheap reachability probe used by the health tool. */
  async probe(): Promise<{ reachable: boolean; latencyMs: number | null; detail: string }> {
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.config.baseUrl}/models`, {
        method: "GET",
        headers: { authorization: `Bearer ${this.config.apiKey}` },
        signal: controller.signal,
      });
      const latencyMs = Date.now() - startedAt;
      if (response.ok) return { reachable: true, latencyMs, detail: "GET /models succeeded." };
      return { reachable: false, latencyMs, detail: `GET /models returned ${response.status}.` };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { reachable: false, latencyMs: null, detail };
    } finally {
      clearTimeout(timer);
    }
  }
}
