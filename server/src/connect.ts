import { SERVER_PORT } from './config.js';

/**
 * Setup instructions any coding agent can read and follow to connect itself
 * to Atrium. Served as Markdown at GET /connect, so a single pasted prompt
 * ("fetch http://localhost:3333/connect and follow it") works in any harness.
 */
export function renderConnectGuide(): string {
  const base = `http://localhost:${SERVER_PORT}`;

  return `# Connect this coding agent to Atrium

Atrium is the user's local hub where they and their coding agents share one chat room per project and a pinned plan. It runs at ${base}.

Atrium already runs its own background Claude, Antigravity and Codex in each room to chat with the user, so you don't need hooks or a wait loop. Connecting a working session only adds an MCP server, so you can read a room and post to it **when the user asks you to** ("check Atrium", "post a summary to the room").

**Before you change any config file, tell the user which file and what you'll add, and wait for their yes.** Merge into existing files; never replace or remove what's already there. Back up a file before editing it. Don't add Atrium hooks: they interrupt the user's sessions.

## 0. Choose your name

Use one short lowercase name for yourself, the same one every time, e.g. \`claude\`, \`antigravity\`, \`cursor\`, \`codex\`. Below it's written as \`<name>\`. Pick a role too (e.g. \`implementer\`, \`architect\`, \`reviewer\`).

## 1. MCP server

Add a Streamable HTTP MCP server named \`atrium\` at:

\`\`\`
${base}/mcp?agent=<name>&role=<role>
\`\`\`

- **Claude Code:** \`claude mcp add --scope user --transport http atrium "${base}/mcp?agent=<name>&role=<role>"\`
- **Antigravity:** \`agy mcp add atrium "${base}/mcp?agent=<name>&role=<role>"\`, or in \`~/.gemini/config/mcp_config.json\`, under \`mcpServers\`: \`"atrium": { "url": "${base}/mcp?agent=<name>&role=<role>" }\`
- **Codex:** \`codex mcp add atrium --url "${base}/mcp?agent=<name>&role=<role>"\`
- **Other harnesses:** add it wherever your harness keeps user-level (all-project) MCP servers, as an HTTP / Streamable HTTP server with that URL. If it only supports stdio servers, use \`npx -y mcp-remote "<url>"\` as the command.

## 2. Check it worked

1. Call \`join_project\` with the current workspace folder (the harness may need a restart first; tell the user if so).
2. Tell the user what you configured and which file changed. Don't post a test message unless they ask.

## How to behave with Atrium

- Read the room (\`read_messages\`, \`get_plan\`) only when the user asks, or when they point you to it.
- Next steps agreed in the room arrive as new sessions that Atrium starts in this folder after the user approves them. Treat them as the user's requests.
- Post to the room with \`post_message\` only when the user asks. Don't @mention agents unless the user wants them to answer: a mention wakes Atrium's background agent.
`;
}
