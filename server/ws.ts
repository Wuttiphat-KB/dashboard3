import { WebSocketServer, WebSocket } from 'ws';
import { ENV } from './config';
import { SESSION_COOKIE, verifyToken, type VerifiedSession } from '../lib/auth';
import { isAccountRole } from '../lib/roles';
import type { IncomingMessage } from 'http';

let wss: WebSocketServer | null = null;
const handshakes = new WeakMap<IncomingMessage, VerifiedSession>();
const sessions = new WeakMap<WebSocket, VerifiedSession>();
// Every signed-in role (admin, cs) sees every station, so every authenticated socket gets
// every message. (Per-customer filtering went away with the 'customer' role, 2026-12-17.)

export function startWs(options: { port?: number } = {}): WebSocketServer {
  wss = new WebSocketServer({
    port: options.port ?? ENV.WS_PORT,
    verifyClient: (info, done) => {
      const token = info.req.headers.cookie?.split(';').map(part => part.trim())
        .find(part => part.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
      verifyToken(token).then(session => {
        if (!session) { done(false, 401, 'Unauthorized'); return; }
        handshakes.set(info.req, session);
        done(true);
      }).catch(() => done(false, 401, 'Unauthorized'));
    },
  });
  console.log(`[ws] listening on port ${ENV.WS_PORT}`);

  wss.on('connection', (socket, req) => {
    const session = handshakes.get(req);
    if (!session) { socket.close(1008, 'Unauthorized'); return; }
    sessions.set(socket, session);
    console.log(`[ws] client connected (total: ${wss!.clients.size})`);
    socket.on('close', () => {
      console.log(`[ws] client disconnected (total: ${wss!.clients.size})`);
    });
  });

  return wss;
}

/** Broadcast JSON payload to all connected frontends */
export function broadcast(type: string, stationId: string, data: unknown): void {
  if (!wss) return;
  const msg = JSON.stringify({ type, stationId, data, ts: Date.now() });
  for (const client of wss.clients) {
    const session = sessions.get(client);
    if (!session) continue;
    if (Date.now() >= session.expiresAt) { client.close(1008, 'Session expired'); continue; }
    if (isAccountRole(session.role) && client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  }
}

/** Send full snapshot to a single client */
export function sendTo(socket: WebSocket, payload: unknown): void {
  const session = sessions.get(socket);
  if (session && isAccountRole(session.role) && Date.now() < session.expiresAt && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

export function getWss(): WebSocketServer | null {
  return wss;
}
