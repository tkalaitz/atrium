import { randomUUID } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { Router as createRouter } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  advanceCursor,
  getPlan,
  getRoomContributors,
  joinOrCreateProjectRoom,
  listRooms,
  postMessage,
  readMessages,
  requireRoom,
  updatePlan,
} from './db.js';
import {
  removeActiveSession,
  touchActiveSession,
  upsertActiveSession,
} from './participants.js';
import { listVaultNotes, publishToVault, readVaultNote } from './vault.js';

interface AgentIdentity {
  agentName: string;
  agentRole: string;
  defaultRoom: string | null;
}

interface ManagedMcpSession {
  sessionId: string;
  identity: AgentIdentity;
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  lastActivityMs: number;
}

const sessions = new Map<string, ManagedMcpSession>();

function extractIdentity(req: Request): AgentIdentity {
  const rawAgent =
    typeof req.query.agent === 'string' ? req.query.agent.trim() : '';
  const rawRole =
    typeof req.query.role === 'string' ? req.query.role.trim() : '';
  const rawRoom =
    typeof req.query.room === 'string' ? req.query.room.trim().toLowerCase() : '';

  return {
    agentName: rawAgent.slice(0, 48) || 'unknown-agent',
    agentRole: rawRole.slice(0, 48) || 'assistant',
    defaultRoom: rawRoom || null,
  };
}

function formatToolResult(data: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function formatToolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: message,
      },
    ],
  };
}

function createAtriumMcpServer(
  identity: AgentIdentity,
  onRoomActivity?: (roomSlug: string) => void
): McpServer {
  const server = new McpServer(
    {
      name: 'atrium',
      version: '0.1.0',
    },
    {
      instructions: `You are connected to Atrium as "${identity.agentName}" (role: "${identity.agentRole}"). Start by calling join_project(project_path) with your current workspace folder so you automatically join the same room as any other harness working in that repo. Use read_messages and get_plan to inspect shared context, post_message to discuss architecture or share status updates, update_plan to maintain the room's pinned Markdown plan, and list_vault_notes / read_vault_note / publish_to_vault to read from or publish notes into the local Obsidian Vault.`,
    }
  );

  // Room this session last joined
  let currentRoom: string | null = identity.defaultRoom;

  // Join or create a project room by canonical local folder path (deduplicates across harnesses)
  server.registerTool(
    'join_project',
    {
      title: 'Join or Create Project Room by Folder Path',
      description:
        'Canonicalizes a local workspace path (expanding ~, resolving symlinks, and walking up to the Git repo root) so multiple harnesses working in the same repository automatically join the exact same Atrium room. Returns the room slug, recent messages and pinned plan.',
      inputSchema: {
        project_path: z
          .string()
          .min(1)
          .describe(
            'Absolute or ~-prefixed path to your current workspace or subdirectory (e.g. "~/Developer/my-project")'
          ),
        name: z
          .string()
          .optional()
          .describe('Optional display name if creating a new project room'),
      },
    },
    async ({ project_path, name }) => {
      try {
        const joined = joinOrCreateProjectRoom({
          projectPath: project_path,
          name,
        });
        onRoomActivity?.(joined.room.slug);
        currentRoom = joined.room.slug;
        const recentMessages = readMessages(joined.room.slug, { limit: 25 });
        const lastRecent = recentMessages[recentMessages.length - 1];
        if (lastRecent) {
          advanceCursor(identity.agentName, joined.room.slug, lastRecent.id);
        }
        const planData = getPlan(joined.room.slug);
        return formatToolResult({
          created: joined.created,
          canonical_path: joined.canonical_path,
          room: joined.room,
          plan_markdown: planData.plan_markdown,
          recent_messages: recentMessages,
        });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // Discovery helper: list_rooms
  server.registerTool(
    'list_rooms',
    {
      title: 'List Atrium Rooms',
      description:
        'Returns all available Atrium rooms with their slug, name, optional project_path and message count.',
      inputSchema: {},
    },
    async () => {
      try {
        return formatToolResult({
          connected_as: {
            agent: identity.agentName,
            role: identity.agentRole,
          },
          rooms: listRooms(),
        });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 1. read_messages(room_slug, limit?, since_id?)
  server.registerTool(
    'read_messages',
    {
      title: 'Read Room Messages',
      description:
        'Returns recent messages in an Atrium room in chronological order. Pass since_id to fetch only messages newer than a specific message ID.',
      inputSchema: {
        room_slug: z
          .string()
          .min(1)
          .describe('Room slug, e.g. "general"'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Maximum number of messages to return (default 50)'),
        since_id: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Optional message ID cursor; returns messages with id > since_id'),
      },
    },
    async ({ room_slug, limit, since_id }) => {
      try {
        onRoomActivity?.(room_slug);
        const messages = readMessages(room_slug, {
          limit,
          sinceId: since_id,
        });
        const lastRead = messages[messages.length - 1];
        if (lastRead) {
          advanceCursor(identity.agentName, room_slug, lastRead.id);
        }
        return formatToolResult({
          room_slug,
          count: messages.length,
          messages,
        });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 2. post_message(room_slug, content)
  server.registerTool(
    'post_message',
    {
      title: 'Post Room Message',
      description:
        'Posts a Markdown message to an Atrium room under your connected agent identity, parses @mentions, persists to SQLite, and broadcasts live over WebSocket.',
      inputSchema: {
        room_slug: z
          .string()
          .min(1)
          .describe('Target room slug, e.g. "general"'),
        content: z
          .string()
          .min(1)
          .describe('Markdown content of the message (supports code blocks and @mentions)'),
      },
    },
    async ({ room_slug, content }) => {
      try {
        onRoomActivity?.(room_slug);
        const message = postMessage({
          roomSlug: room_slug,
          senderName: identity.agentName,
          senderRole: identity.agentRole,
          content,
        });
        return formatToolResult({
          posted: true,
          message,
        });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 3. get_plan(room_slug)
  server.registerTool(
    'get_plan',
    {
      title: 'Get Room Plan',
      description:
        "Returns the room's current pinned plan_markdown.",
      inputSchema: {
        room_slug: z
          .string()
          .min(1)
          .describe('Room slug, e.g. "general"'),
      },
    },
    async ({ room_slug }) => {
      try {
        onRoomActivity?.(room_slug);
        const planData = getPlan(room_slug);
        return formatToolResult(planData);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 4. update_plan(room_slug, plan_markdown)
  server.registerTool(
    'update_plan',
    {
      title: 'Update Room Plan',
      description:
        "Replaces the room's pinned Markdown plan and broadcasts the update live to all connected Atrium clients.",
      inputSchema: {
        room_slug: z
          .string()
          .min(1)
          .describe('Room slug, e.g. "general"'),
        plan_markdown: z
          .string()
          .describe('Complete updated Markdown content for the shared plan'),
      },
    },
    async ({ room_slug, plan_markdown }) => {
      try {
        onRoomActivity?.(room_slug);
        const updated = updatePlan(room_slug, plan_markdown, identity.agentName);
        return formatToolResult(updated);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 6. publish_to_vault(room_slug, title, content, subfolder?)
  server.registerTool(
    'publish_to_vault',
    {
      title: 'Publish Note to Obsidian Vault',
      description:
        'Writes a clean Markdown file with YAML frontmatter (title, room, date, authors) into the configured Obsidian Vault directory.',
      inputSchema: {
        room_slug: z
          .string()
          .min(1)
          .describe('Room slug associated with this note, e.g. "general"'),
        title: z
          .string()
          .min(1)
          .describe('Note title (also used to derive the .md filename)'),
        content: z
          .string()
          .min(1)
          .describe('Markdown body to write below the YAML frontmatter'),
        subfolder: z
          .string()
          .optional()
          .describe(
            'Optional subfolder inside OBSIDIAN_VAULT_PATH (defaults to OBSIDIAN_DEFAULT_SUBFOLDER, e.g. "Atrium")'
          ),
      },
    },
    async ({ room_slug, title, content, subfolder }) => {
      try {
        onRoomActivity?.(room_slug);
        const room = requireRoom(room_slug);
        const contributors = getRoomContributors(room.slug);
        const authors = Array.from(
          new Set([...contributors, identity.agentName])
        );
        const result = publishToVault({
          roomSlug: room.slug,
          title,
          content,
          subfolder,
          authors,
        });
        return formatToolResult({
          published: true,
          ...result,
          authors,
        });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 7. list_vault_notes(subfolder?)
  server.registerTool(
    'list_vault_notes',
    {
      title: 'List Obsidian Vault Notes',
      description:
        'Lists Markdown notes strictly inside OBSIDIAN_VAULT_PATH (optionally scoped to a subfolder) so you can pull existing project notes for context.',
      inputSchema: {
        subfolder: z
          .string()
          .optional()
          .describe(
            'Optional relative subfolder inside the Obsidian Vault (omit to search the vault root)'
          ),
      },
    },
    async ({ subfolder }) => {
      try {
        const listing = listVaultNotes(subfolder);
        return formatToolResult(listing);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 8. read_vault_note(relative_path)
  server.registerTool(
    'read_vault_note',
    {
      title: 'Read Obsidian Vault Note',
      description:
        'Reads the full Markdown content of a note strictly inside OBSIDIAN_VAULT_PATH.',
      inputSchema: {
        relative_path: z
          .string()
          .min(1)
          .describe(
            'Path to the note relative to OBSIDIAN_VAULT_PATH, e.g. "Atrium/Architecture Plan.md"'
          ),
      },
    },
    async ({ relative_path }) => {
      try {
        const note = readVaultNote(relative_path);
        return formatToolResult(note);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  return server;
}

// Periodically clean up idle MCP sessions (> 2 hours inactive)
setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [sessionId, managed] of sessions.entries()) {
    if (managed.lastActivityMs < cutoff) {
      sessions.delete(sessionId);
      removeActiveSession(`mcp:${sessionId}`);
      void managed.transport.close().catch(() => {});
      void managed.server.close().catch(() => {});
    }
  }
}, 5 * 60 * 1000).unref();

export function createMcpRouter(): Router {
  const router = createRouter();

  router.all('/', async (req: Request, res: Response) => {
    try {
      const sessionIdHeader = req.headers['mcp-session-id'];
      const sessionId = Array.isArray(sessionIdHeader)
        ? sessionIdHeader[0]
        : sessionIdHeader;

      if (sessionId) {
        const existing = sessions.get(sessionId);
        if (!existing) {
          res.status(404).json({
            jsonrpc: '2.0',
            error: {
              code: -32001,
              message: 'MCP session not found or expired. Re-initialize connection.',
            },
            id: null,
          });
          return;
        }

        existing.lastActivityMs = Date.now();
        touchActiveSession(`mcp:${sessionId}`);

        await existing.transport.handleRequest(req, res, req.body);

        if (req.method === 'DELETE') {
          sessions.delete(sessionId);
          removeActiveSession(`mcp:${sessionId}`);
        }
        return;
      }

      // No mcp-session-id header: check if this is an initialize POST
      if (req.method === 'POST' && isInitializeRequest(req.body)) {
        const identity = extractIdentity(req);
        let initializedSessionId: string | null = null;

        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (newSessionId: string) => {
            initializedSessionId = newSessionId;
            sessions.set(newSessionId, {
              sessionId: newSessionId,
              identity,
              server: mcpServer,
              transport,
              lastActivityMs: Date.now(),
            });
            upsertActiveSession({
              id: `mcp:${newSessionId}`,
              name: identity.agentName,
              role: identity.agentRole,
              transport: 'mcp',
              roomSlug: identity.defaultRoom,
            });
          },
        });

        const mcpServer = createAtriumMcpServer(identity, (roomSlug) => {
          if (initializedSessionId) {
            touchActiveSession(
              `mcp:${initializedSessionId}`,
              roomSlug.trim().toLowerCase()
            );
          }
        });

        transport.onclose = () => {
          const sid = transport.sessionId ?? initializedSessionId;
          if (sid) {
            sessions.delete(sid);
            removeActiveSession(`mcp:${sid}`);
          }
        };

        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      // Stateless single-shot POST fallback for lightweight scripts calling tools directly
      if (req.method === 'POST' && req.body && typeof req.body === 'object') {
        const identity = extractIdentity(req);
        const statelessTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        const statelessServer = createAtriumMcpServer(identity);
        res.on('close', () => {
          void statelessTransport.close().catch(() => {});
          void statelessServer.close().catch(() => {});
        });
        await statelessServer.connect(statelessTransport);
        await statelessTransport.handleRequest(req, res, req.body);
        return;
      }

      // Friendly discovery response when someone opens /mcp in a browser
      if (req.method === 'GET') {
        const accept = req.headers.accept ?? '';
        if (!accept.includes('text/event-stream')) {
          const identity = extractIdentity(req);
          res.status(200).json({
            service: 'Atrium MCP Server',
            transport: 'Streamable HTTP',
            detected_identity: {
              agent: identity.agentName,
              role: identity.agentRole,
            },
            tools: [
              'join_project',
              'list_rooms',
              'read_messages',
              'post_message',
              'get_plan',
              'update_plan',
              'publish_to_vault',
              'list_vault_notes',
              'read_vault_note',
            ],
            hint: 'Connect an MCP client using Streamable HTTP to POST /mcp?agent=<name>&role=<role>',
          });
          return;
        }
      }

      res.status(400).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message:
            'Bad Request: missing mcp-session-id header or valid initialize payload.',
        },
        id: null,
      });
    } catch (err) {
      console.error('[Atrium MCP] Error handling request:', err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: 'Internal MCP server error',
          },
          id: null,
        });
      }
    }
  });

  return router;
}
