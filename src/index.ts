import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ConfigError, loadConfig } from "./config.js";
import { loadDotEnv } from "./env.js";
import { createServer } from "./server.js";

async function main(): Promise<void> {
  loadDotEnv();

  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`Error: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }

  const server = createServer({ config });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`decisions-guard MCP server running on stdio (model: ${config.model}, api: ${config.apiType})`);
}

main().catch((error: unknown) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
