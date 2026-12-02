// The MCP setup instructions are the entire onboarding funnel (SPEC §8) and
// must cover the field, not one vendor (§5.6). The server URL is identical
// across all clients; only where you enter it differs.
//
// Written for people who have never edited a config file: each client is a
// short `intro` and numbered `steps` in plain language. A value the reader
// types or pastes into a form (a name, the URL) is a `field` with its own copy
// button; a message to send to a chat assistant is a `message`; a code block
// (`code`) is only for real code — a terminal command or a config file. In a
// step's text, `**text**` marks a button or menu name and `[label](href)` is a
// link. Shared by the Agents page and the public /connect page.
export const CLAUDE_DIRECTORY_URL = "https://claude.ai/directory/offprint";

export type SetupField = { label: string; value: string };

export type SetupStep = {
  text: string;
  fields?: SetupField[];
  // Something to send in a chat, shown as a copyable quoted message.
  message?: string;
  // A command or config file, shown as a copyable code block.
  code?: string;
};

export type SetupClient = {
  name: string;
  intro?: string;
  steps: SetupStep[];
  // Shown after the steps, for anything that doesn't fit one (e.g. merging
  // into an existing config file).
  note?: string;
};

// The last step for every client: the browser sign-in that grants access.
const SIGN_IN =
  "A browser window opens. Sign in to Offprint, check what the app is asking for, and click **Approve**. You only do this once.";

const MERGE_NOTE =
  "If the file already lists other servers, add the offprint entry alongside them rather than replacing the file.";

export function setupSnippets(mcpUrl: string): SetupClient[] {
  const jsonBlock = JSON.stringify(
    { mcpServers: { offprint: { url: mcpUrl } } },
    null,
    2,
  );
  const windsurfBlock = JSON.stringify(
    { mcpServers: { offprint: { serverUrl: mcpUrl } } },
    null,
    2,
  );
  const zedBlock = JSON.stringify(
    { context_servers: { offprint: { url: mcpUrl } } },
    null,
    2,
  );
  const continueBlock = `mcpServers:\n  - name: offprint\n    type: streamable-http\n    url: ${mcpUrl}`;
  const openClawBlock = JSON.stringify(
    {
      mcp: {
        servers: {
          offprint: {
            url: mcpUrl,
            transport: "streamable-http",
            auth: "oauth",
          },
        },
      },
    },
    null,
    2,
  );
  const name = { label: "Name", value: "Offprint" };
  const url = { label: "URL", value: mcpUrl };

  return [
    {
      name: "Claude Code",
      intro:
        "Claude Code runs in your terminal, so connecting takes one command.",
      steps: [
        {
          // User scope: one sign-in serves every project on the machine.
          text: "Open a terminal and run this command. It adds Offprint for every project on this computer.",
          code: `claude mcp add --transport http --scope user offprint ${mcpUrl}`,
        },
        {
          text: "Start Claude Code, type **/mcp**, choose **offprint**, then choose **Authenticate**.",
        },
        { text: SIGN_IN },
      ],
    },
    {
      name: "Claude Desktop",
      intro:
        "Works in the Claude desktop app and on claude.ai. Offprint is in Claude's connector directory, so there's nothing to type.",
      steps: [
        {
          text: `Open [Offprint in Claude’s connector directory](${CLAUDE_DIRECTORY_URL}) and click **Connect**. Or, in Claude, go to **Settings → Connectors**, search for “Offprint” and click **Add**.`,
        },
        {
          text: "Not listed for you? Add it by address instead: go to **Settings → Connectors → Add custom connector**, enter these details, and click **Add**.",
          fields: [name, url],
        },
        { text: SIGN_IN },
      ],
    },
    {
      name: "ChatGPT",
      intro:
        "ChatGPT adds custom connectors through its developer mode, which you turn on once.",
      steps: [
        {
          text: "In ChatGPT, open **Settings → Connectors → Advanced** and turn on **Developer mode**.",
        },
        {
          text: "Back in **Connectors**, click **Add connector** and fill in:",
          fields: [
            name,
            { label: "MCP server URL", value: mcpUrl },
            { label: "Authentication", value: "OAuth" },
          ],
        },
        { text: SIGN_IN },
      ],
    },
    {
      name: "Grok",
      intro: "Works on grok.com. Custom connectors need a paid Grok plan.",
      steps: [
        {
          text: "Go to [grok.com/connectors](https://grok.com/connectors), click **New Connector** and choose **Custom**.",
        },
        {
          text: "Enter these details, then save and turn the connector on.",
          fields: [name, url],
        },
        { text: SIGN_IN },
      ],
    },
    {
      name: "Grok Bot",
      intro:
        "Grok Bot can add Offprint itself. Ask it in a chat and approve what it sets up.",
      steps: [
        {
          text: "In a chat with your Grok Bot, send:",
          message: `Add Offprint as a custom remote MCP server. Name: Offprint. URL: ${mcpUrl}`,
        },
        {
          text: "Grok Bot shows an approval card. Check that the name is Offprint and the server URL matches, then click **Save**.",
        },
        {
          text: "When Grok asks you to sign in, sign in to Offprint, check what it's asking for, and click **Approve**. You only do this once.",
        },
      ],
      note: "Once added, Offprint is available to every Bot on your account.",
    },
    {
      name: "Grok Build (formerly Cursor)",
      intro:
        "The Grok Build desktop app, which was called Cursor until November 2026, keeps its MCP servers in a settings file. You paste a few lines into it once.",
      steps: [
        {
          text: "Open the file **~/.cursor/mcp.json** in your home folder (Grok Build still uses the .cursor folder). If it doesn't exist yet, create it.",
        },
        {
          text: "Paste this into the file, save it, and restart Grok Build.",
          code: jsonBlock,
        },
        {
          text: "Open **Customize → MCPs** in the sidebar. Offprint is listed there; click the sign-in prompt next to it.",
        },
        { text: SIGN_IN },
      ],
      note: `${MERGE_NOTE} The Grok Build terminal app reads the same file, so this sets up both.`,
    },
    {
      name: "Cline",
      intro: "Cline has a form for remote servers, so there's no file to edit.",
      steps: [
        {
          text: "In the Cline panel, click the **MCP Servers** icon, open the **Remote Servers** tab, and fill in:",
          fields: [
            { label: "Server name", value: "offprint" },
            { label: "Server URL", value: mcpUrl },
          ],
        },
        { text: "Click **Add Server**." },
        { text: SIGN_IN },
      ],
    },
    {
      name: "Windsurf",
      intro:
        "Windsurf keeps its MCP servers in a settings file. You paste a few lines into it once.",
      steps: [
        {
          text: "Open **Windsurf Settings → Cascade → MCP servers** and click **View raw config**. Windsurf opens a file called mcp_config.json.",
        },
        {
          text: "Paste this into the file and save it.",
          code: windsurfBlock,
        },
        { text: "Back in MCP servers, click **Refresh**." },
        { text: SIGN_IN },
      ],
      note: MERGE_NOTE,
    },
    {
      name: "Zed",
      intro:
        "Zed reads MCP servers from its settings file, where they're called context servers.",
      steps: [
        {
          text: "In Zed, open your settings file (**Zed → Settings → Open Settings**).",
        },
        {
          text: "Paste this inside the outer braces and save.",
          code: zedBlock,
        },
        {
          text: "Open the **Agent** panel; Offprint is listed under its servers.",
        },
        { text: SIGN_IN },
      ],
      note: "If you already have a context_servers section, add the offprint entry inside it.",
    },
    {
      name: "Continue",
      intro:
        "Continue reads MCP servers from its config file. You paste a few lines into it once.",
      steps: [
        {
          text: "In the Continue panel, open its settings and choose to edit the config file (config.yaml).",
        },
        {
          text: "Paste this into the file and save it.",
          code: continueBlock,
        },
        { text: SIGN_IN },
      ],
      note: "If the file already has an mcpServers section, add just the offprint entry under it.",
    },
    {
      name: "OpenClaw",
      intro:
        "OpenClaw is configured from a file plus one sign-in command in your terminal.",
      steps: [
        {
          text: "Open the file openclaw.json in the .openclaw folder of your home directory, paste this in, and save.",
          code: openClawBlock,
        },
        {
          text: "In a terminal, run this command to sign in.",
          code: "openclaw mcp login offprint",
        },
        { text: SIGN_IN },
      ],
      note: MERGE_NOTE,
    },
    {
      name: "Anything else (generic MCP config)",
      intro:
        "Any app that supports remote MCP servers can connect. Look for a setting called MCP, connectors, tools or integrations.",
      steps: [
        {
          text: "Add a new server with these details. If the app asks for a transport, choose **Streamable HTTP**; for authentication, choose **OAuth**.",
          fields: [name, url],
        },
        {
          text: "If the app is set up through a config file instead, this is the usual shape:",
          code: jsonBlock,
        },
        { text: SIGN_IN },
      ],
    },
  ];
}
