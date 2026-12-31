const LEGACY_TOKEN_KEY = 'tradederiv_jwt';

try {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(LEGACY_TOKEN_KEY);
  }
} catch {
  // ignore storage errors
}

export function getStoredToken(): string | null {
  return null;
}

export function setStoredToken(_token: string | null): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(LEGACY_TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function safeExternalHref(raw: unknown, fallback = 'https://t.deriv.link?t=FSDRTFVTSKPA'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return fallback;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
}

export function sanitizeUiError(err: unknown, fallback = 'Operation temporarily unavailable. Please try again.'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const cleaned = String(raw || '').trim();
  if (!cleaned) return fallback;

  // Strip raw JSON payloads (e.g. upstream 503 JSON objects)
  if (cleaned.startsWith('{') || cleaned.startsWith('[') || /"\s*error\s*"\s*:/i.test(cleaned)) {
    if (/503|UNAVAILABLE|high demand|overloaded|quota|rate.?limit|429/i.test(cleaned)) {
      return 'Market intelligence engine is experiencing high demand. Please retry in a moment.';
    }
    return fallback;
  }

  // Strip internal infrastructure, model names, env vars, SQL, or stack details
  if (
    /gemini|genai|google|anthropic|openai|GEMINI_API_KEY|DATABASE_URL|postgres|neon\.tech|SELECT\s+|INSERT\s+|UPDATE\s+|stack|node_modules|TypeError|ReferenceError|ECONNREFUSED|ENOTFOUND/i.test(
      cleaned
    )
  ) {
    if (/503|UNAVAILABLE|high demand|overloaded|429|timeout/i.test(cleaned)) {
      return 'Market intelligence engine is experiencing high demand. Please retry in a moment.';
    }
    return fallback;
  }

  return cleaned.length > 220 ? `${cleaned.slice(0, 217)}...` : cleaned;
}

const inflightGetRequests = new Map<string, Promise<unknown>>();
const CACHEABLE_PUBLIC_GET_RE =
  /^\/api\/(?:settings\/public|market\/instruments|exchange\/pairs|strategies\/catalog|bots\/strategies|deriv\/contracts-for)\b/;

export async function apiFetch<T = any>(
  path: string,
  options: RequestInit & { skipAuth?: boolean } = {}
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };

  const isPublicCacheableGet = method === 'GET' && Boolean(options.skipAuth) && CACHEABLE_PUBLIC_GET_RE.test(path);
  const resolvedCache: RequestCache = options.cache ?? (isPublicCacheableGet ? 'default' : 'no-store');
  const canDedupe = method === 'GET' && !options.signal && resolvedCache !== 'reload';
  const dedupeKey = canDedupe ? `${options.skipAuth ? 'pub' : 'auth'}:${resolvedCache}:${path}` : '';

  if (canDedupe) {
    const existing = inflightGetRequests.get(dedupeKey);
    if (existing) {
      return existing as Promise<T>;
    }
  }

  const execPromise = (async (): Promise<T> => {
    const resp = await fetch(path, {
      credentials: 'same-origin',
      cache: resolvedCache,
      ...options,
      headers,
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const apiErr = new Error(sanitizeUiError(data.error, `Request failed (${resp.status})`)) as Error & {
        status?: number;
        code?: string;
        email?: string;
        emailDispatch?: { sent?: boolean; status?: string };
      };
      apiErr.status = resp.status;
      if (typeof data.code === 'string') apiErr.code = data.code;
      if (typeof data.email === 'string') apiErr.email = data.email;
      if (data.emailDispatch && typeof data.emailDispatch === 'object') {
        apiErr.emailDispatch = data.emailDispatch;
      }
      throw apiErr;
    }
    return data as T;
  })();

  if (canDedupe) {
    inflightGetRequests.set(dedupeKey, execPromise);
    execPromise.finally(() => {
      if (inflightGetRequests.get(dedupeKey) === execPromise) {
        inflightGetRequests.delete(dedupeKey);
      }
    });
  }

  return execPromise;
}

let activeClientDerivAppId = '1089';

export function setClientDerivAppId(appId?: string | null): void {
  const cleaned = String(appId || '').trim();
  if (/^\d{3,10}$/.test(cleaned)) {
    activeClientDerivAppId = cleaned;
  }
}

export function getClientDerivAppId(): string {
  return activeClientDerivAppId;
}

// Direct Browser Deriv WebSocket Helper (with automatic backend fallback or mock simulation when DB locked)
export async function fetchDerivTickHistoryDirect(symbol: string, count = 100, useMock = false): Promise<number[]> {
  if (useMock) {
    const res = await apiFetch<{ latestPrice: number; recentDigits: number[] }>(
      `/api/market/digit-analysis?symbol=${encodeURIComponent(symbol)}&count=${count}&mock=1`
    );
    return res.recentDigits.map((d) => Number(`${Math.floor(res.latestPrice)}.${String(d)}`));
  }
  try {
    return await new Promise<number[]>((resolve, reject) => {
      const ws = new WebSocket(
        `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(getClientDerivAppId())}&l=EN&brand=deriv`
      );
      const timer = setTimeout(() => {
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error('timeout'));
      }, 3500);

      ws.onopen = () => {
        ws.send(JSON.stringify({ ticks_history: symbol, adjust_start_time: 1, count, end: 'latest', style: 'ticks' }));
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          clearTimeout(timer);
          ws.close();
          if (msg.history?.prices?.length) {
            resolve(msg.history.prices.map((p: any) => Number(p)));
          } else {
            reject(new Error('no prices'));
          }
        } catch (err) {
          clearTimeout(timer);
          ws.close();
          reject(err);
        }
      };
      ws.onerror = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });
  } catch {
    const res = await apiFetch<{ latestPrice: number; recentDigits: number[] }>(
      `/api/market/digit-analysis?symbol=${encodeURIComponent(symbol)}&count=${count}`
    );
    return res.recentDigits.map((d) => Number(`${Math.floor(res.latestPrice)}.${d}`));
  }
}

export function subscribeDerivTicksDirect(
  symbol: string,
  onTick: (price: number, epoch: number) => void,
  useMock = false
): () => void {
  if (useMock) {
    let lastPrice = 1000;
    let consecutiveFailures = 0;
    let pausedUntil = 0;
    const timer = setInterval(async () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now < pausedUntil) {
        onTick(lastPrice, Math.floor(now / 1000));
        return;
      }
      try {
        const res = await apiFetch<{ latestPrice: number }>(
          `/api/market/digit-analysis?symbol=${encodeURIComponent(symbol)}&count=20&mock=1`
        );
        if (res?.latestPrice) {
          lastPrice = Number(res.latestPrice);
        }
        consecutiveFailures = 0;
      } catch {
        consecutiveFailures += 1;
        const backoffMs = Math.min(30000, 1500 * Math.pow(2, Math.min(4, consecutiveFailures)));
        pausedUntil = Date.now() + backoffMs;
        lastPrice = Number((lastPrice + (Math.random() - 0.5) * 0.4).toFixed(2));
      }
      onTick(lastPrice, Math.floor(Date.now() / 1000));
    }, 1800);
    return () => clearInterval(timer);
  }
  let closed = false;
  let ws: WebSocket | null = null;
  try {
    ws = new WebSocket(
      `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(getClientDerivAppId())}&l=EN&brand=deriv`
    );
    ws.onopen = () => {
      if (!closed && ws) {
        ws.send(JSON.stringify({ ticks: symbol, subscribe: 1 }));
      }
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.msg_type === 'tick' && msg.tick) {
          onTick(Number(msg.tick.quote), Number(msg.tick.epoch));
        }
      } catch {
        // ignore malformed tick frames
      }
    };
    ws.onerror = () => {
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  } catch {
    // ignore socket construction errors
  }
  return () => {
    closed = true;
    try { ws?.close(); } catch { /* ignore */ }
  };
}

export async function getQuantumSession() {
  return apiFetch<{
    session: any;
    activePrediction: any;
    latestPrediction: any;
  }>('/api/quantum/session');
}

export async function stopQuantumAnalysis(reason = 'Stopped by trader') {
  return apiFetch<{ ok: boolean; stoppedSessionId?: string | null; message?: string }>('/api/quantum/stop', {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function getDbotSettings() {
  return apiFetch<{ settings: import('../types').UserDbotSettings }>('/api/bots/settings');
}

export async function updateDbotSettings(patch: Partial<import('../types').UserDbotSettings>) {
  return apiFetch<{ settings: import('../types').UserDbotSettings }>('/api/bots/settings', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export async function getAdminQuantumAnalytics() {
  return apiFetch<import('../types').AdminQuantumAnalytics>('/api/admin/analytics/quantum');
}

