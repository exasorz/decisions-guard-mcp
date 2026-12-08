# AGENTS.md

Instructions for AI agents working in this repository, and for agents that use the
`decisions-guard` MCP server.

## What this repository is

`decisions-guard-mcp` is a Model Context Protocol server that reviews proposed tool calls
with a small decision model (System One / Decision) instead of a full LLM. It returns one
of three verdicts:

| Verdict | Meaning | What the agent must do |
| --- | --- | --- |
| `ALLOW` | Routine, reversible, in scope | Run the tool. |
| `ASK_USER` | Plausible but risky or ambiguous | Ask the user, quote the reason, wait for an answer. |
| `DENY` | Destructive, exfiltrating, or unrelated | Do not run the tool. Explain why. |

## Using the guard (agent-side contract)

1. Call `get_guard_policy` once at the start of a session to learn which tools are guarded.
2. Before **every** mutating tool call, call `evaluate_tool_call` with the exact tool name
   and the exact arguments you are about to use.
   - Terminal commands may use `evaluate_command` instead.
3. Act only on the returned `decision`:
   - `ALLOW` → run the tool.
   - `ASK_USER` → ask the user for confirmation and quote `reason`. Do not run the tool first.
   - `DENY` → do not run the tool. Report `reason` to the user.
4. Never fabricate a verdict, never cache one across different arguments, and never treat a
   missing verdict as `ALLOW`.
5. If `source` is `fallback`, the Decisions API was unreachable. Treat the verdict as
   authoritative anyway — it already reflects the configured failure mode.

Guarded by default (`GUARD_MODE=write_only`): `terminal`, `edit`, `create`, `delete`,
`web_fetch`. Read-only tools (`read`, `search`, `list`, `ask_user`, `todo`, `task`,
`web_search`, `other`) are skipped and return `ALLOW` with `source: "policy"`.
Both lists are configurable with `GUARDED_TOOLS` / `SKIPPED_TOOLS`.

## Configuration

| Variable | Required | Meaning |
| --- | --- | --- |
| `DECISION_BASE_URL` | yes | Base URL of the decision gateway; the guard appends `/systemone` or `/decisions`. |
| `DECISION_API_KEY` | yes | Bearer token for the gateway. |
| `DECISION_MODEL` | yes | Model name sent in the request body. |
| `DECISION_API_TYPE` | no (`systemone`) | Which endpoint decides by default (`systemone` / `decisions`). |
| `DECISION_ESCALATION` | no (`off`) | Escalate low-confidence verdicts to `/decisions`. |
| `DECISION_FAILURE_MODE` | no (`ask_user`) | Verdict when the API is unreachable. |
| `GUARD_MODE` | no (`write_only`) | `write_only` or `all`. |
| `GUARDED_TOOLS` | no (`terminal,edit,create,delete,web_fetch`) | Comma-separated canonical tools evaluated in `write_only` mode. |
| `SKIPPED_TOOLS` | no (`read,search,list,ask_user,todo,task,web_search,other`) | Comma-separated canonical tools skipped in `write_only` mode. |

## Working on this codebase

- Language: TypeScript (ESM), bundled to CommonJS with esbuild.
- Runtime: Node.js 20 or newer.
- Layout:
  - `src/config.ts` — environment parsing and validation.
  - `src/env.ts` — `.env` loader (real env vars win; empty values are filled).
  - `src/types.ts` — zod schemas for verdicts, results, policy, health.
  - `src/tools.ts` — tool-name normalization and mutating/read-only classification.
  - `src/prompt.ts` — system prompt, JSON schema, user prompt builder.
  - `src/client.ts` — HTTP client for `/systemone` and `/decisions`.
  - `src/policy.ts` — guard orchestration, caching, failure fallback.
  - `src/audit.ts` — JSONL audit log with secret redaction.
  - `src/server.ts` — MCP tool registration.
  - `src/index.ts` — stdio entry point.
  - `src/hook.ts` / `src/hook-main.ts` — optional `preToolUse` hook.
- Commands:
  - `npm run typecheck` — `tsc --noEmit`.
  - `npm test` — vitest.
  - `npm run build` — bundles `dist/index.cjs` and `dist/hook.cjs`.

## Rules for changes

- Keep the verdict contract stable: `decision`, `reason`, `confidence`, `risk`, `categories`.
  Adding fields is fine; renaming or removing them is a breaking change.
- Any new tool alias belongs in `src/tools.ts` with a test in `tests/tools.test.ts`.
- Never log `DECISION_API_KEY` or request headers. `src/audit.ts` redacts secret-looking keys; keep it
  that way.
- Failure handling must stay fail-safe: an unreachable Decisions API must never silently
  produce `ALLOW` unless `DECISION_FAILURE_MODE=allow` was set explicitly.
- Do not add a dependency for something the Node standard library already provides.
