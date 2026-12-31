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
const COLD_START_STATUSES = new Set([502, 503, 504]);
const METAT5_GET_RETRY_RE = /^\/api\/integrations\/metat5\//;

export interface ApiFetchOptions extends RequestInit {
  skipAuth?: boolean;
  retryOnColdStart?: boolean;
  maxRetries?: number;
  onWaking?: (attempt: number, status: number) => void;
}

function waitMs(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      if (signal.aborted) {
        clearTimeout(t);
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    }
  });
}

export async function apiFetch<T = any>(
  path: string,
  options: ApiFetchOptions = {}
): Promise<T> {
  const { skipAuth, retryOnColdStart, maxRetries, onWaking, ...fetchOptions } = options;
  const method = (fetchOptions.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((fetchOptions.headers as Record<string, string>) || {}),
  };

  const isPublicCacheableGet = method === 'GET' && Boolean(skipAuth) && CACHEABLE_PUBLIC_GET_RE.test(path);
  const resolvedCache: RequestCache = fetchOptions.cache ?? (isPublicCacheableGet ? 'default' : 'no-store');
  const canDedupe = method === 'GET' && !fetchOptions.signal && resolvedCache !== 'reload' && !onWaking;
  const dedupeKey = canDedupe ? `${skipAuth ? 'pub' : 'auth'}:${resolvedCache}:${path}` : '';

  if (canDedupe) {
    const existing = inflightGetRequests.get(dedupeKey);
    if (existing) {
      return existing as Promise<T>;
    }
  }

  const shouldRetry =
    retryOnColdStart === true || (retryOnColdStart !== false && method === 'GET' && METAT5_GET_RETRY_RE.test(path));
  const retryCap = shouldRetry ? Math.max(0, Math.min(4, maxRetries ?? 3)) : 0;

  const execPromise = (async (): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const resp = await fetch(path, {
        credentials: 'same-origin',
        cache: resolvedCache,
        ...fetchOptions,
        headers,
      });

      if (COLD_START_STATUSES.has(resp.status) && attempt < retryCap) {
        onWaking?.(attempt + 1, resp.status);
        const baseDelay = Math.min(6000, 1000 * Math.pow(2.2, attempt));
        const jitter = Math.floor(Math.random() * 250);
        await waitMs(baseDelay + jitter, fetchOptions.signal);
        continue;
      }

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const fallbackMsg = COLD_START_STATUSES.has(resp.status)
          ? 'Broker service is waking up. Please try again in a moment.'
          : `Request failed (${resp.status})`;
        const apiErr = new Error(sanitizeUiError(data.error, fallbackMsg)) as Error & {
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
    }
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
      const ws = new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public');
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
    ws = new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public');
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

