// Adapted from vercel-labs/mcp-for-next.js scripts/test-client.mjs: points
// at the local server, sends the DEV_MCP_TOKEN bearer token, and
// calls the whoami tool.
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";

const origin =
  process.argv.slice(2).find((argument) => argument !== "--") ||
  "http://localhost:3000";

const token = process.env.DEV_MCP_TOKEN;
if (!token) {
  console.error("Set DEV_MCP_TOKEN in the environment (see .env.local).");
  process.exit(1);
}

async function main() {
  const client = new Client({
    name: "offprint-test-client",
    version: "1.0.0",
  });
  const endpoint = new URL("/mcp", `${origin}/`);
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: {
      headers: { Authorization: `Bearer ${token}` },
    },
  });

  console.log("Connecting to", endpoint.toString());
  await client.connect(transport);

  console.log("Connected", client.getServerCapabilities());

  const { tools } = await client.listTools();
  console.log(
    "Tools",
    tools.map((tool) => tool.name),
  );

  const result = await client.callTool({ name: "whoami", arguments: {} });
  console.log("Result", JSON.stringify(result, null, 2));

  await client.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
