import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import jwt from 'jsonwebtoken';
import { WebSocket, WebSocketServer } from 'ws';
import { config } from '../config.ts';
import { queryOne } from '../db.ts';
import { derivWs, type TickData } from '../deriv-client.ts';
import { bandwidthMonitor } from '../bandwidth-monitor.ts';
import {
  brokerEventEmitter,
  evaluateBrokerRiskAndTriggers,
  hasActiveBrokerExposure,
  listBrokerEvents,
  type PersistedBrokerEvent,
} from './broker-engine.ts';

export interface BrokerStreamTokenClaims {
  scope: 'metat5_stream';
  userId: number;
  accountRef: string;
  keyId?: string;
  jti: string;
}

interface AuthenticatedSocket extends WebSocket {
  isAlive?: boolean;
  authenticated?: boolean;
  userId?: number;
  accountRef?: string;
  subscribedSymbols?: Set<string>;
  authTimer?: ReturnType<typeof setTimeout>;
}

function getStreamSigningSecret(): string {
  // Derive an isolated domain-separated signing secret for broker WS stream tokens
  const base = config.metat5.hmacSecret || config.jwtSecret;
  return crypto.createHmac('sha256', base).update('metat5-broker-stream-v2').digest('hex');
}

export function mintBrokerStreamToken(params: {
  userId: number;
  accountRef: string;
  keyId?: string;
  ttlSeconds?: number;
}): { token: string; expiresAt: string; expiresInSeconds: number } {
  const ttl = Math.min(900, Math.max(60, Math.trunc(params.ttlSeconds || 300)));
  const claims: BrokerStreamTokenClaims = {
    scope: 'metat5_stream',
    userId: params.userId,
    accountRef: params.accountRef,
    keyId: params.keyId,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const token = jwt.sign(claims, getStreamSigningSecret(), {
    algorithm: 'HS256',
    expiresIn: ttl,
    issuer: 'trade-deriv-broker',
    audience: 'metat5-stream',
  });
  return {
    token,
    expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    expiresInSeconds: ttl,
  };
}

export function verifyBrokerStreamToken(rawToken: string): BrokerStreamTokenClaims | null {
  try {
    const decoded = jwt.verify(rawToken, getStreamSigningSecret(), {
      algorithms: ['HS256'],
      issuer: 'trade-deriv-broker',
      audience: 'metat5-stream',
      clockTolerance: 15,
    }) as Partial<BrokerStreamTokenClaims>;
    if (
      decoded.scope !== 'metat5_stream' ||
      typeof decoded.userId !== 'number' ||
      !decoded.accountRef
    ) {
      return null;
    }
    return decoded as BrokerStreamTokenClaims;
  } catch {
    return null;
  }
}

let activeBrokerWss: WebSocketServer | null = null;
const accountRooms = new Map<string, Set<AuthenticatedSocket>>();
const symbolRooms = new Map<string, Set<AuthenticatedSocket>>();
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let unsubscribeTick: (() => void) | null = null;
let onBrokerEventBound: ((evt: PersistedBrokerEvent) => void) | null = null;

function addSocketToAccountRoom(accountRef: string, ws: AuthenticatedSocket): void {
  let set = accountRooms.get(accountRef);
  if (!set) {
    set = new Set();
    accountRooms.set(accountRef, set);
  }
  set.add(ws);
}

function removeSocketFromRooms(ws: AuthenticatedSocket): void {
  if (ws.accountRef) {
    const set = accountRooms.get(ws.accountRef);
    if (set) {
      set.delete(ws);
      if (set.size === 0) accountRooms.delete(ws.accountRef);
    }
  }
  if (ws.subscribedSymbols) {
    for (const sym of ws.subscribedSymbols) {
      const set = symbolRooms.get(sym);
      if (set) {
        set.delete(ws);
        if (set.size === 0) symbolRooms.delete(sym);
      }
    }
    ws.subscribedSymbols.clear();
  }
}

function safeSend(ws: WebSocket, frame: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      const payload = JSON.stringify(frame);
      ws.send(payload);
      bandwidthMonitor.recordWsOutbound(`metat5:${String(frame.type || 'event')}`, Buffer.byteLength(payload));
    } catch {
      // ignore send errors on closing sockets
    }
  }
}

async function finalizeAuth(ws: AuthenticatedSocket, rawToken: string, initialSinceSeq?: number): Promise<void> {
  const claims = verifyBrokerStreamToken(rawToken);
  if (!claims) {
    safeSend(ws, { type: 'error', code: 'INVALID_STREAM_TOKEN', message: 'Invalid or expired broker stream token.' });
    ws.close(4001, 'Unauthorized');
    return;
  }

  // Verify account ownership still matches DB
  const acct = await queryOne<{ user_id: number; status: string; account_event_seq: string | number }>(
    'SELECT user_id, status, COALESCE(account_event_seq, 0) AS account_event_seq FROM metat5_accounts WHERE metat5_account_ref = $1',
    [claims.accountRef]
  ).catch(() => null);
  if (!acct || Number(acct.user_id) !== claims.userId) {
    safeSend(ws, { type: 'error', code: 'ACCOUNT_NOT_AUTHORIZED', message: 'Account is not authorized for this token.' });
    ws.close(4003, 'Forbidden');
    return;
  }

  if (ws.authTimer) {
    clearTimeout(ws.authTimer);
    ws.authTimer = undefined;
  }

  ws.authenticated = true;
  ws.userId = claims.userId;
  ws.accountRef = claims.accountRef;
  ws.subscribedSymbols = ws.subscribedSymbols || new Set();
  addSocketToAccountRoom(claims.accountRef, ws);

  const latestRow = await queryOne<{ max_seq: string | number }>(
    'SELECT COALESCE(MAX(event_seq), 0) AS max_seq FROM metat5_broker_events WHERE metat5_account_ref = $1',
    [claims.accountRef]
  ).catch(() => ({ max_seq: 0 }));

  safeSend(ws, {
    type: 'broker.welcome',
    accountRef: claims.accountRef,
    latestEventSeq: Number(latestRow?.max_seq || 0),
    accountEventSeq: Number(acct.account_event_seq || 0),
    serverTime: new Date().toISOString(),
  });

  if (initialSinceSeq !== undefined && Number.isFinite(initialSinceSeq) && initialSinceSeq >= 0) {
    const missed = await listBrokerEvents({
      accountRef: claims.accountRef,
      userId: claims.userId,
      sinceSeq: initialSinceSeq,
      limit: 500,
    }).catch(() => []);
    for (const evt of missed) {
      safeSend(ws, {
        type: 'broker.event',
        replayed: true,
        eventSeq: evt.eventSeq,
        accountSeq: evt.accountSeq,
        eventUid: evt.eventUid,
        accountRef: evt.accountRef,
        eventType: evt.eventType,
        payload: evt.payload,
        createdAt: evt.createdAt,
      });
    }
    safeSend(ws, {
      type: 'broker.resync_complete',
      sinceSeq: initialSinceSeq,
      replayedCount: missed.length,
    });
  }
}

export function createMetaT5BrokerWebSocketServer(): WebSocketServer {
  if (activeBrokerWss) return activeBrokerWss;

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  activeBrokerWss = wss;

  wss.on('connection', (rawWs: WebSocket, req: IncomingMessage) => {
    const ws = rawWs as AuthenticatedSocket;
    ws.isAlive = true;
    ws.authenticated = false;
    ws.subscribedSymbols = new Set();

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    // Accept stream token via query string (?token=...), Authorization: Bearer header, or initial auth frame
    let initialToken = '';
    let initialSinceSeq: number | undefined;
    try {
      const url = new URL(req.url || '/ws/metat5', 'http://localhost');
      initialToken = url.searchParams.get('token') || '';
      const rawSince = url.searchParams.get('sinceSeq');
      if (rawSince !== null && rawSince !== '') {
        const parsed = Number(rawSince);
        if (Number.isFinite(parsed) && parsed >= 0) initialSinceSeq = Math.trunc(parsed);
      }
    } catch {
      // ignore malformed url
    }
    if (!initialToken) {
      const authHeader = req.headers.authorization || '';
      if (authHeader.startsWith('Bearer ')) {
        initialToken = authHeader.slice(7).trim();
      }
    }

    if (initialToken) {
      finalizeAuth(ws, initialToken, initialSinceSeq).catch(() => {
        ws.close(4001, 'Unauthorized');
      });
    } else {
      ws.authTimer = setTimeout(() => {
        if (!ws.authenticated) {
          safeSend(ws, { type: 'error', code: 'AUTH_TIMEOUT', message: 'Authentication required within 10 seconds.' });
          ws.close(4001, 'Auth timeout');
        }
      }, 10_000);
    }

    ws.on('message', async (raw) => {
      let msg: any;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        safeSend(ws, { type: 'error', code: 'INVALID_JSON', message: 'Frames must be valid JSON.' });
        return;
      }

      const type = String(msg?.type || '');
      if (type === 'ping') {
        safeSend(ws, { type: 'pong', serverTime: Date.now() });
        return;
      }

      if (type === 'auth') {
        if (ws.authenticated) {
          safeSend(ws, { type: 'error', code: 'ALREADY_AUTHENTICATED', message: 'Socket is already authenticated.' });
          return;
        }
        const token = String(msg?.token || '').trim();
        const sinceSeq =
          msg?.sinceSeq !== undefined && Number.isFinite(Number(msg.sinceSeq))
            ? Math.max(0, Math.trunc(Number(msg.sinceSeq)))
            : undefined;
        await finalizeAuth(ws, token, sinceSeq);
        return;
      }

      if (!ws.authenticated || !ws.accountRef || !ws.userId) {
        safeSend(ws, { type: 'error', code: 'UNAUTHENTICATED', message: 'Authenticate first.' });
        return;
      }

      if (type === 'resync') {
        const sinceSeq = Math.max(0, Math.trunc(Number(msg?.sinceSeq || 0)));
        const missed = await listBrokerEvents({
          accountRef: ws.accountRef,
          userId: ws.userId,
          sinceSeq,
          limit: 500,
        }).catch(() => []);
        for (const evt of missed) {
          safeSend(ws, {
            type: 'broker.event',
            replayed: true,
            eventSeq: evt.eventSeq,
            accountSeq: evt.accountSeq,
            eventUid: evt.eventUid,
            accountRef: evt.accountRef,
            eventType: evt.eventType,
            payload: evt.payload,
            createdAt: evt.createdAt,
          });
        }
        safeSend(ws, { type: 'broker.resync_complete', sinceSeq, replayedCount: missed.length });
        return;
      }

      if (type === 'subscribe_quotes' && Array.isArray(msg?.symbols)) {
        const symbols = msg.symbols
          .map((s: unknown) => String(s || '').trim())
          .filter((s: string) => s.length > 0 && s.length <= 40)
          .slice(0, 50);
        for (const sym of symbols) {
          ws.subscribedSymbols!.add(sym);
          let set = symbolRooms.get(sym);
          if (!set) {
            set = new Set();
            symbolRooms.set(sym, set);
          }
          set.add(ws);
          derivWs.ensureSymbolSubscribed(sym).catch(() => {});
          // Send immediate snapshot if available
          const snap = derivWs.getLatestTick(sym);
          if (snap) {
            safeSend(ws, {
              type: 'quote',
              symbol: sym,
              bid: snap.bid,
              ask: snap.ask,
              quote: snap.quote,
              epoch: snap.epoch,
              pipSize: snap.pipSize,
              source: snap.source || 'deriv_ws',
            });
          }
        }
        safeSend(ws, { type: 'quotes.subscribed', symbols });
        return;
      }

      if (type === 'unsubscribe_quotes' && Array.isArray(msg?.symbols)) {
        for (const rawSym of msg.symbols) {
          const sym = String(rawSym || '').trim();
          ws.subscribedSymbols!.delete(sym);
          const set = symbolRooms.get(sym);
          if (set) {
            set.delete(ws);
            if (set.size === 0) symbolRooms.delete(sym);
          }
        }
        return;
      }
    });

    ws.on('close', () => {
      if (ws.authTimer) clearTimeout(ws.authTimer);
      removeSocketFromRooms(ws);
    });

    ws.on('error', () => {
      if (ws.authTimer) clearTimeout(ws.authTimer);
      removeSocketFromRooms(ws);
    });
  });

  // Subscribe to post-commit persisted broker events & fan out strictly to authorized account rooms
  onBrokerEventBound = (evt: PersistedBrokerEvent) => {
    const room = accountRooms.get(evt.accountRef);
    if (!room || room.size === 0) return;
    const frame = {
      type: 'broker.event',
      replayed: false,
      eventSeq: evt.eventSeq,
      accountSeq: evt.accountSeq,
      eventUid: evt.eventUid,
      accountRef: evt.accountRef,
      eventType: evt.eventType,
      payload: evt.payload,
      createdAt: evt.createdAt,
    };
    for (const sock of room) {
      safeSend(sock, frame);
    }
  };
  brokerEventEmitter.on('broker_event', onBrokerEventBound);

  // Fan out live public market quotes from derivWs to subscribed broker terminals
  const lastRiskEvalBySymbol = new Map<string, number>();
  let tickRiskEvalInFlight = false;
  unsubscribeTick = derivWs.onTick((tick: TickData) => {
    const room = symbolRooms.get(tick.symbol);
    if (room && room.size > 0) {
      const frame = {
        type: 'quote',
        symbol: tick.symbol,
        bid: tick.bid,
        ask: tick.ask,
        quote: tick.quote,
        epoch: tick.epoch,
        pipSize: tick.pipSize,
        source: tick.source || 'deriv_ws',
      };
      for (const sock of room) {
        safeSend(sock, frame);
      }
    }
    if (
      accountRooms.size > 0 &&
      hasActiveBrokerExposure(tick.symbol) &&
      !tickRiskEvalInFlight
    ) {
      const nowMs = Date.now();
      const prev = lastRiskEvalBySymbol.get(tick.symbol) || 0;
      if (nowMs - prev >= 1500) {
        lastRiskEvalBySymbol.set(tick.symbol, nowMs);
        tickRiskEvalInFlight = true;
        evaluateBrokerRiskAndTriggers()
          .catch(() => {})
          .finally(() => {
            tickRiskEvalInFlight = false;
          });
      }
    }
  });

  // 30-second heartbeat sweeping dead sockets
  heartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      const sock = client as AuthenticatedSocket;
      if (sock.isAlive === false) {
        removeSocketFromRooms(sock);
        sock.terminate();
        continue;
      }
      sock.isAlive = false;
      try {
        sock.ping();
      } catch {
        removeSocketFromRooms(sock);
        sock.terminate();
      }
    }
  }, 30_000);
  heartbeatTimer.unref?.();

  return wss;
}

export function getActiveMetaT5SubscribedSymbols(): string[] {
  return Array.from(symbolRooms.keys());
}

export function getMetaT5RealtimeStats() {
  return {
    activeConnections: activeBrokerWss ? activeBrokerWss.clients.size : 0,
    activeAccountRooms: accountRooms.size,
    subscribedSymbolRooms: symbolRooms.size,
  };
}

export function shutdownMetaT5BrokerWebSocketServer(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (unsubscribeTick) {
    unsubscribeTick();
    unsubscribeTick = null;
  }
  if (onBrokerEventBound) {
    brokerEventEmitter.off('broker_event', onBrokerEventBound);
    onBrokerEventBound = null;
  }
  if (activeBrokerWss) {
    activeBrokerWss.close();
    activeBrokerWss = null;
  }
  accountRooms.clear();
  symbolRooms.clear();
}
