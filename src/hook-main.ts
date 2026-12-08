/**
 * Process entry point for the preToolUse hook.
 *
 * Reads the hook event from stdin and writes exactly one JSON decision object to
 * stdout. Diagnostics go to stderr so they never corrupt the hook output.
 */
import { loadDotEnv } from "./env.js";
import { runHook } from "./hook.js";

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}

async function main(): Promise<void> {
  loadDotEnv();
  const raw = await readStdin();
  const output = await runHook(raw);
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

main().catch((error: unknown) => {
  console.error(`[decisions-guard] hook failed: ${String(error)}`);
  process.stdout.write(
    `${JSON.stringify({
      permissionDecision: "ask",
      permissionDecisionReason: "Decisions Guard failed unexpectedly; confirm this tool call manually.",
    })}\n`,
  );
});
