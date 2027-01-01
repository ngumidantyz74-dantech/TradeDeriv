import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import {
  parseCookies,
  verifyJwtToken,
  USER_SESSION_COOKIE,
} from '../middleware/auth.ts';
import { derivFeed, type LiveQuote } from './deriv-feed.ts';
import { terminalEvents, getAccountOverview } from './engine.ts';
import { queryOne } from '../db.ts';

interface ClientState {
  ws: WebSocket;
  userId: number | null;
  accountId: number | null;
  symbols: Set<string>;
  isAlive: boolean;
}

export const TERMINAL_SESSION_COOKIE = 'td_terminal_session';

function safeSend(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // ignore send errors
    }
  }
}

function authenticateUpgradeRequest(req: IncomingMessage): number | null {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const qToken = url.searchParams.get('token');
    if (qToken) {
      const decoded = verifyJwtToken(qToken);
      if (decoded?.id) return Number(decoded.id);
    }
  } catch {
    // ignore URL parse error
  }
  const cookies = parseCookies(req.headers.cookie);
  const raw = cookies[TERMINAL_SESSION_COOKIE] || cookies[USER_SESSION_COOKIE] || '';
  if (!raw) return null;
  const decoded = verifyJwtToken(raw);
  return decoded?.id ? Number(decoded.id) : null;
}

export function createTerminalWebSocketServer(): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const clients = new Set<ClientState>();

  derivFeed.onTick((quote: LiveQuote) => {
    for (const c of clients) {
      if (c.symbols.size === 0 || c.symbols.has(quote.symbol)) {
        safeSend(c.ws, { type: 'tick', data: quote });
      }
    }
  });

  derivFeed.on('status', (status) => {
    for (const c of clients) {
      safeSend(c.ws, { type: 'feed:status', data: status });
    }
  });

  terminalEvents.on('trade:update', ({ userId, accountId, overview }) => {
    for (const c of clients) {
      if (c.userId === userId && (!c.accountId || c.accountId === accountId)) {
        safeSend(c.ws, { type: 'trade:update', accountId, data: overview });
      }
    }
  });

  terminalEvents.on('account:equity', ({ userId, accountId, metrics, positions }) => {
    for (const c of clients) {
      if (c.userId === userId && c.accountId === accountId) {
        safeSend(c.ws, { type: 'account:equity', accountId, data: { metrics, positions } });
      }
    }
  });

  terminalEvents.on('balance:update', (payload) => {
    const { userId, accountId, ...data } = payload || {};
    for (const c of clients) {
      if (c.userId === userId && (!c.accountId || c.accountId === accountId)) {
        safeSend(c.ws, { type: 'balance:update', accountId, data });
      }
    }
  });

  const heartbeat = setInterval(() => {
    for (const c of clients) {
      if (!c.isAlive) {
        clients.delete(c);
        try {
          c.ws.terminate();
        } catch {
          // ignore
        }
        continue;
      }
      c.isAlive = false;
      try {
        c.ws.ping();
      } catch {
        // ignore
      }
    }
  }, 25000);

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const userId = authenticateUpgradeRequest(req);
    const state: ClientState = {
      ws,
      userId,
      accountId: null,
      symbols: new Set(),
      isAlive: true,
    };
    clients.add(state);

    safeSend(ws, { type: 'feed:status', data: derivFeed.getStatus() });

    ws.on('pong', () => {
      state.isAlive = true;
    });

    ws.on('message', async (raw) => {
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.type === 'subscribe_quotes' && Array.isArray(msg.symbols)) {
        state.symbols = new Set(msg.symbols.map((s: any) => String(s)).filter(Boolean));
        const snapshot = derivFeed.getAllQuotes(Array.from(state.symbols));
        safeSend(ws, { type: 'quotes:snapshot', data: snapshot });
        return;
      }

      if (msg.type === 'subscribe_account' && msg.accountId) {
        if (!state.userId) {
          safeSend(ws, { type: 'error', code: 'AUTH_REQUIRED', message: 'Authentication required' });
          return;
        }
        const aid = Number(msg.accountId);
        if (!Number.isInteger(aid) || aid <= 0) return;
        const owned = await queryOne<{ id: number }>(
          'SELECT id FROM terminal_accounts WHERE id = $1 AND user_id = $2',
          [aid, state.userId]
        );
        if (!owned) {
          safeSend(ws, { type: 'error', code: 'ACCOUNT_OWNERSHIP_MISMATCH', message: 'Access denied' });
          return;
        }
        state.accountId = aid;
        try {
          const overview = await getAccountOverview(state.userId, aid);
          safeSend(ws, { type: 'trade:update', accountId: aid, data: overview });
        } catch {
          // ignore
        }
      }
    });

    ws.on('close', () => {
      clients.delete(state);
    });
  });

  return wss;
}
