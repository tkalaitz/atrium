import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { decideAccess } from './access.js';
import { atriumEvents } from './events.js';
import {
  listParticipants,
  removeActiveSession,
  touchActiveSession,
  upsertActiveSession,
} from './participants.js';

interface ExtendedWebSocket extends WebSocket {
  clientId?: string;
  isAlive?: boolean;
}

export function attachWebSocketHub(httpServer: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    // Upgrades skip Express middleware, so apply the same access rule here
    verifyClient: ({ req }: { req: import('node:http').IncomingMessage }) =>
      decideAccess(req).allowed,
  });

  function broadcast(type: string, payload: unknown): void {
    const serialized = JSON.stringify({ type, payload });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  }

  // Forward domain events to all connected WebSocket clients
  atriumEvents.on('room:created', (p) => broadcast('room:created', p));
  atriumEvents.on('room:updated', (p) => broadcast('room:updated', p));
  atriumEvents.on('room:deleted', (p) => broadcast('room:deleted', p));
  atriumEvents.on('message:created', (p) => broadcast('message:created', p));
  atriumEvents.on('plan:updated', (p) => broadcast('plan:updated', p));
  atriumEvents.on('participants:updated', (p) =>
    broadcast('participants:updated', p)
  );
  atriumEvents.on('settings:updated', (p) => broadcast('settings:updated', p));
  atriumEvents.on('away:updated', (p) => broadcast('away:updated', p));
  atriumEvents.on('agents:working', (p) => broadcast('agents:working', p));
  atriumEvents.on('handoffs:updated', (p) => broadcast('handoffs:updated', p));

  wss.on('connection', (ws: ExtendedWebSocket) => {
    const clientId = `web:${randomUUID()}`;
    ws.clientId = clientId;
    ws.isAlive = true;

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    // Send initial participant snapshot
    ws.send(
      JSON.stringify({
        type: 'participants:updated',
        payload: { participants: listParticipants() },
      })
    );

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          type?: string;
          name?: string;
          role?: string;
          roomSlug?: string;
        };

        if (msg.type === 'hello' || msg.type === 'presence') {
          upsertActiveSession({
            id: clientId,
            name: typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : 'you',
            role: typeof msg.role === 'string' && msg.role.trim() ? msg.role.trim() : 'human',
            transport: 'web',
            roomSlug: typeof msg.roomSlug === 'string' ? msg.roomSlug : null,
          });
        } else if (msg.type === 'switch_room' && typeof msg.roomSlug === 'string') {
          touchActiveSession(clientId, msg.roomSlug);
        }
      } catch {
        // Ignore malformed frames
      }
    });

    ws.on('close', () => {
      removeActiveSession(clientId);
    });

    ws.on('error', () => {
      removeActiveSession(clientId);
    });
  });

  const heartbeat = setInterval(() => {
    for (const rawClient of wss.clients) {
      const client = rawClient as ExtendedWebSocket;
      if (client.isAlive === false) {
        if (client.clientId) removeActiveSession(client.clientId);
        client.terminate();
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }, 30_000);

  wss.on('close', () => clearInterval(heartbeat));

  return wss;
}
