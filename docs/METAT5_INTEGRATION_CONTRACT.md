# TRADE DERIV ↔ METAT5 Canonical Integration Contract (v2 — Authoritative CFD Brokerage)

> **Status:** Authoritative TRADE DERIV-side **v2** contract (100% backward-compatible with **v1** endpoints).  
> Share this document verbatim with the separate **METAT5** trading terminal repository (`https://metat5.onrender.com`).

---

## 1. Architecture & Authority Boundaries

1. **TRADE DERIV** (`app.dqianalyser.site` / primary repository) is the **sole authoritative CFD broker**:
   - User identity, credentials (Argon2id + legacy bcrypt verification), SSO launch & direct-login verification
   - CFD account ownership, modes (`real`/`demo`), account status, leverage, trading permissions
   - Real and existing demo wallet balances & allocated CFD capital (zero synthetic or automatic demo capital)
   - Authoritative instrument specifications (`contractSize`, `tickSize`, `tickValue`, `pipSize`, `spread`, `min/max/step` volume, `maxLeverage`, `marginRate`, `commissionPerLot`, `swapLong`, `swapShort`, `tradingHours`)
   - Transactional order execution engine (market & pending orders, SL/TP, partial & full closes, realized/unrealized PnL, commissions, swap accrual, margin call & stop-out liquidation)
   - Single append-only immutable financial ledger (`metat5_ledger_entries`), immutable execution/deal history (`metat5_deals`), persisted real-time event outbox (`metat5_broker_events`), and reconciliation/audit logs
2. **METAT5** (`https://metat5.onrender.com`) is the **client-side CFD trading terminal** responsible for:
   - Authenticating customers via **TRADE DERIV SSO launch** OR **server-to-server direct login** (never creating duplicate independent accounts or storing plaintext passwords)
   - Displaying live quotes, charts, account snapshot, positions, pending orders, deals, margin metrics, and order tickets sourced strictly from TRADE DERIV
   - Forwarding user order/modify/close/cancel actions to TRADE DERIV via HMAC-SHA256 signed requests with `Idempotency-Key`
   - Subscribing to `/ws/metat5` for real-time sequenced broker events and quotes, using `sinceSeq` resync on reconnect
3. **Official Deriv** is strictly a **public market-data and chart provider** (`ticks`, `candles`). Official Deriv accounts, balances, cashier, and order execution MUST NEVER be used as the source of internal CFD funds.
4. **Zero Fake / Synthetic Capital:** Neither platform may fabricate balances, inject automatic demo capital, or bypass actual TRADE DERIV wallet availability.

---

## 2. Exact Environment Variables

### TRADE DERIV (Render)
| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `METAT5_BASE_URL` | Yes (to enable) | — | Base HTTPS URL of METAT5 (`https://metat5.onrender.com`). No trailing slash. |
| `METAT5_HMAC_SECRET` | Yes (to enable) | — | High-entropy shared secret (minimum 32 bytes / 64 hex chars). Must match METAT5 identically. Never expose to browsers. |
| `METAT5_SERVICE_KEY_ID` | Optional | `metat5-primary` | Service key identifier. |
| `METAT5_SSO_CALLBACK_PATH` | Optional | `/sso/callback` | Path on METAT5 handling SSO ticket redemption. |
| `METAT5_SSO_TICKET_TTL_SECONDS` | Optional | `90` | Ticket lifetime in seconds, clamped `30..300`. |
| `METAT5_ALLOWED_ORIGINS` | Optional | — | Comma-separated allowed METAT5 browser origins. |
| `METAT5_MAX_QUOTE_AGE_MS` | Optional | `15000` | Maximum allowed quote age for order execution (`1000..120000` ms). Stale quotes reject with `409 STALE_PRICE`. |
| `METAT5_COMMISSION_PER_LOT` | Optional | `3.5` | Default commission per standard lot (USD) for Forex/Metals. |
| `METAT5_MARGIN_CALL_PCT` | Optional | `100` | Margin level % triggering `account.margin_call` event. |
| `METAT5_STOP_OUT_PCT` | Optional | `50` | Margin level % triggering automatic worst-position stop-out liquidation. |
| `METAT5_SLIPPAGE_DEFAULT_PIPS` | Optional | `20` | Default max allowed slippage in points when `requestedPrice` is provided. |
| `METAT5_SWAP_ENABLED` | Optional | `true` | Enables idempotent daily UTC swap rollover. |
| `METAT5_STRICT_DERIV_QUOTES` | Optional | `false` | When `true`, rejects non-`deriv_ws` quotes (`live_pulse`/`cached`) for order execution. |
| `DERIV_WS_URL` | Optional | `wss://ws.derivws.com/websockets/v3` | Official Deriv public market-data WebSocket endpoint (sequentially falls back to `ws.binaryws.com`, `green.derivws.com`, `blue.derivws.com`). |
| `DATABASE_URL_DIRECT` | Optional | — | Non-pooled Neon PostgreSQL URL used solely by a short-lived `max: 1` pool when running schema migrations (`001`–`007`, including `007_metat5_sso_tickets_id_repair.sql`). |
| `PG_POOL_MAX` | Optional | `4` (remote) / `10` (local) | Bounded runtime pool size (`2..10`). Lower values minimize Neon idle compute-hours and connections. |
| `FORCE_SCHEMA_SYNC` | Optional | `false` | Set `true` only once to bypass the `schema_migrations` fast-path check and force DDL re-verification. |

### METAT5 (Separate Render Service)
| Variable | Required | Description |
| --- | --- | --- |
| `TRADEDERIV_BASE_URL` | Yes | Base HTTPS URL of TRADE DERIV (`https://app.dqianalyser.site`). |
| `TRADEDERIV_WS_URL` | Yes | WebSocket URL (`wss://app.dqianalyser.site/ws/metat5`). |
| `TRADE_DERIV_AUTH_LOGIN_PATH` | Yes | Exact direct-login verification path: **`/api/integrations/metat5/auth/verify-credentials`** (`POST`, HMAC-SHA256 signed). |
| `METAT5_HMAC_SECRET` | Yes | Exact same shared secret as TRADE DERIV `METAT5_HMAC_SECRET`. |
| `METAT5_SERVICE_KEY_ID` | Optional | Must match TRADE DERIV `METAT5_SERVICE_KEY_ID` (defaults to `metat5-primary`). |

---

## 3. Service-to-Service Authentication (HMAC-SHA256)

Every server-to-server call from METAT5 to TRADE DERIV MUST include:

| Header | Format | Rules |
| --- | --- | --- |
| `X-MetaT5-Key-Id` | string | Must match configured `METAT5_SERVICE_KEY_ID`. |
| `X-MetaT5-Timestamp` | integer Unix seconds | Must be within `±300` seconds of TRADE DERIV server clock. |
| `X-MetaT5-Nonce` | URL-safe string (`[A-Za-z0-9_-]{16,128}`) | Unique per `(key_id, nonce)`. Persisted 10 min; replays return `401 NONCE_REPLAYED`. |
| `X-MetaT5-Signature` | `v1=<lowercase-hex>` | Constant-time verified HMAC-SHA256 using `METAT5_HMAC_SECRET`. |

Canonical string to sign (UTF-8, `\n`-joined):
```
<UPPERCASE_HTTP_METHOD>
<EXACT_PATH_WITH_QUERY_STRING>
<X-MetaT5-Timestamp>
<X-MetaT5-Nonce>
<LOWERCASE_SHA256_HEX_OF_RAW_UTF8_BODY>
```
- Empty body / `GET`: hash `""` (`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`).
- Raw body bytes are preserved verbatim prior to JSON parsing for `/api/integrations/metat5*`.
- Missing/invalid config fails closed with `503 METAT5_NOT_CONFIGURED`.

---

## 4. Dual Authentication Modes

### A. Seamless SSO Launch (from TRADE DERIV)
1. Authenticated user calls `POST /api/integrations/metat5/sso/tickets`.
2. Returns fragment URL: `https://metat5.onrender.com/sso/callback#ticket=<raw>&account=<metat5_account_ref>`.
3. METAT5 frontend reads hash, clears it via `history.replaceState`, sends ticket to METAT5 backend.
4. METAT5 backend calls signed `POST /api/integrations/metat5/sso/redeem` (atomic single-use DB update).

### B. Direct Login (inside METAT5)
1. User enters existing TRADE DERIV email & password in METAT5 login form.
2. METAT5 backend forwards `{ email, password, accountRef?, isVirtual? }` over TLS in a signed `POST /api/integrations/metat5/auth/verify-credentials` request.
3. TRADE DERIV verifies password solely using Argon2id/bcrypt (`verifyPasswordHash`), transparently upgrades legacy bcrypt hashes, enforces account `status`, `locked_until`, `trading_suspended`, rate-limits brute-force attempts (20 / 15m per IP+email + 10-failure lockout), and NEVER logs, stores, or returns plaintext passwords.
4. Response includes `{ ok, user, accounts, primaryAccount, stream: { token, expiresAt, expiresInSeconds } }`.

---

## 5. Endpoint Catalog (v1 Compatible + v2 Brokerage)

### A0. Public Zero-DB Readiness Endpoint (No Auth, No DB Queries)
| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/metat5/status` (alias: `/api/integrations/metat5/status`) | Returns `contractVersion: "v2"`, `enabled`, `authLoginPath`, `ssoRedeemPath`, `wsPath`, `brokerRiskPolicy`, `deriv` diagnostics, cached `database` health, `dbStats`, `broker` monitor stats, `realtime` WS counts, and compact `bandwidth` totals. Never exposes secrets and never triggers DB queries or migrations. |

### A. User-Authenticated Endpoints (TRADE DERIV session cookie)
| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/integrations/metat5/config` | Integration status (`enabled`, `terminalUrl`, `callbackPath`, `ticketTtlSeconds`). |
| `GET` | `/api/integrations/metat5/accounts` | Lists user's mapped CFD accounts and live balances. |
| `POST` | `/api/integrations/metat5/sso/tickets` | Issues single-use SSO launch ticket. |
| `POST` | `/api/integrations/metat5/sso/tickets/:ticketId/revoke` | Revokes caller's unredeemed ticket. |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/stream-token` | Mints short-lived `/ws/metat5` stream token strictly for caller's owned account. |
| `POST` | `/api/integrations/metat5/allocations` | Atomic, idempotent wallet → CFD allocation. |
| `POST` | `/api/integrations/metat5/withdrawals` | Atomic, idempotent CFD → wallet withdrawal. |
| `GET` | `/api/integrations/metat5/ledger` | Paginated append-only ledger entries for caller. |
| `POST` | `/api/auth/refresh` | Renews authenticated TradeDeriv customer session cookie (7-day sliding TTL; `GET /api/auth/me` also auto-renews when `< 3.5d` remain). |

### B. Service-to-Service Endpoints (HMAC-SHA256 required — verified before DB access)
> Unauthenticated or invalid-signature requests return `401` immediately in pure CPU with **0 DB queries**. Only validly signed requests trigger `ensureDatabaseSchema()` (fast-path cached) and atomic nonce persistence.

| Method | Path | Version | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/integrations/metat5/sso/redeem` | v1 | Atomically redeems single-use SSO ticket. |
| `POST` | `/api/integrations/metat5/sso/revoke` | v1 | Revokes unredeemed ticket. |
| `POST` | `/api/integrations/metat5/auth/verify-credentials` | **v2** | Direct-login credential verification + accounts + stream token (`TRADE_DERIV_AUTH_LOGIN_PATH`). |
| `POST` | `/api/integrations/metat5/stream/token` | **v2** | Mints short-lived `/ws/metat5` stream token bound to `(userId, accountRef)`. |
| `GET` | `/api/integrations/metat5/instruments` | **v2** | Authoritative CFD instrument specs (`?category=&search=&includeDisabled=`). Supports weak `ETag` / `304 Not Modified` + `Cache-Control: private, max-age=60`. |
| `GET` | `/api/integrations/metat5/instruments/:symbol` | **v2** | Single instrument specification (supports weak `ETag` / `304 Not Modified`). |
| `GET` | `/api/integrations/metat5/quotes?symbols=A,B` | **v2** | Validated live bid/ask/spread quotes (reports per-symbol staleness/closure errors). |
| `GET` | `/api/integrations/metat5/candles?symbol=&granularity=&count=` | **v2** | Historical candles from Official Deriv public feed. |
| `GET` | `/api/integrations/metat5/accounts/:accountRef` | v1 | Account identity mapping & balance snapshot. |
| `GET` | `/api/integrations/metat5/accounts/by-user/:externalUserId` | v1 | All mapped CFD accounts for a user. |
| `GET` | `/api/integrations/metat5/accounts/:accountRef/snapshot` | **v2** | Live balance, equity, margin, freeMargin, marginLevelPct, openPositions, pendingOrders, recentDeals, `latestEventSeq`. |
| `GET` | `/api/integrations/metat5/accounts/:accountRef/positions?status=` | **v2** | Positions (`open` / `closed` / `all`). |
| `GET` | `/api/integrations/metat5/accounts/:accountRef/orders?status=` | **v2** | Orders (`pending` / `filled` / `cancelled` / `rejected` / `all`). |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/orders` | **v2** | Submit `MARKET`, `BUY_LIMIT`, `SELL_LIMIT`, `BUY_STOP`, or `SELL_STOP` order (`Idempotency-Key` required). |
| `PATCH` | `/api/integrations/metat5/accounts/:accountRef/orders/:orderId` | **v2** | Modify pending order `triggerPrice`, `sl`, `tp`. |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/orders/:orderId/cancel` | **v2** | Cancel pending order atomically. |
| `PATCH` | `/api/integrations/metat5/accounts/:accountRef/positions/:positionId` | **v2** | Modify open position `sl`, `tp`. |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/positions/:positionId/close` | **v2** | Partial (`volume < openVolume`) or full close (`volume` omitted or equal). |
| `GET` | `/api/integrations/metat5/accounts/:accountRef/deals` | **v2** | Immutable execution/deal history. |
| `GET` | `/api/integrations/metat5/accounts/:accountRef/events?sinceSeq=` | **v2** | Persisted event catch-up for gapless disconnect recovery. |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/risk-check` | **v2** | Triggers synchronous SL/TP, pending-order & stop-out evaluation. |
| `POST` | `/api/integrations/metat5/rollover/swap` | **v2** | Triggers idempotent daily UTC swap rollover (`rolloverDate?`, `accountRef?`). |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/allocations` | v1 | Atomic, idempotent allocation from real wallet. |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/withdrawals` | v1 | Atomic, idempotent withdrawal back to wallet. |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/margin-sync` | v1 | Monotonic margin/equity sync (legacy compatibility). |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/reconcile` | v1 | Reconciles reported balance against append-only ledger sum (`allocation`, `withdrawal`, `realized_pnl`, `commission`, `swap`, `stop_out`). |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/status` | v1 | Sets status (`active` / `frozen`) without overriding admin locks. |
| `GET` | `/api/integrations/metat5/accounts/:accountRef/ledger` | v1 | Paginated append-only ledger entries. |
| `GET` | `/api/integrations/metat5/reconciliation/reports` | v1 | Recent reconciliation reports. |

---

## 6. Real-Time Broker WebSocket (`/ws/metat5`)

- **Authentication:** Short-lived HS256 JWT (`scope: "metat5_stream"`, `iss: "trade-deriv-broker"`, `aud: "metat5-stream"`, TTL `300s`). Supply via `?token=...`, `Authorization: Bearer <token>`, OR first frame `{ "type": "auth", "token": "...", "sinceSeq": 42 }` (recommended to keep tokens out of proxy URL logs).
- **Client → Server Frames:**
  - `{ "type": "auth", "token": "...", "sinceSeq": 0 }`
  - `{ "type": "resync", "sinceSeq": 42 }`
  - `{ "type": "subscribe_quotes", "symbols": ["R_100", "frxEURUSD"] }`
  - `{ "type": "unsubscribe_quotes", "symbols": ["R_100"] }`
  - `{ "type": "ping" }`
- **Server → Client Frames:**
  - `broker.welcome` — `{ accountRef, latestEventSeq, accountEventSeq, serverTime }`
  - `broker.event` — `{ replayed, eventSeq, accountSeq, eventUid, accountRef, eventType, payload, createdAt }`
    - `eventType` values: `order.created`, `order.filled`, `order.modified`, `order.cancelled`, `order.rejected`, `position.opened`, `position.modified`, `position.partially_closed`, `position.closed`, `account.updated`, `account.margin_call`, `account.stop_out`, `ledger.entry`, `swap.applied`
  - `broker.resync_complete` — `{ sinceSeq, replayedCount }`
  - `quote` — `{ symbol, bid, ask, quote, epoch, pipSize, source }`
  - `pong` — `{ serverTime }`
- **Deduplication & Ordering:** Clients MUST track last processed `eventSeq` and ignore any duplicate `eventUid` already applied. On reconnect, send `sinceSeq = lastProcessedEventSeq`.
- **Heartbeat:** Server sends WebSocket `ping` every 30s and terminates dead connections cleanly.

---

## 7. Execution, Margin, Risk & Ledger Guarantees

- **Pricing Validation:** Market orders execute at live `ask` (BUY) / `bid` (SELL). Stale quotes (`ageMs > METAT5_MAX_QUOTE_AGE_MS`) reject with `409 STALE_PRICE`; closed markets reject with `409 MARKET_CLOSED`; excess slippage rejects with `409 SLIPPAGE_EXCEEDED`.
- **Margin Formula:** `marginRequired = max(0.01, (volume * contractSize * price * quoteToUsd) / min(accountLeverage, maxLeverage))`.
- **Negative Balance Protection:** Balance settlements floor at `0.00`; exact `signed_amount = balanceAfter - balanceBefore` is written to `metat5_ledger_entries` so `SUM(signed_amount)` always matches `allocated_balance` to the exact cent.
- **Stop-Out Liquidation:** When `marginLevelPct <= METAT5_STOP_OUT_PCT`, worst losing position closes automatically until `marginLevelPct > METAT5_STOP_OUT_PCT` or zero open positions remain.
- **Idempotency:** Required on allocations, withdrawals, and order submissions (`8..128` chars). Same key + same fingerprint replays original result (`idempotentReplay: true`); same key + different payload returns `409 IDEMPOTENCY_KEY_CONFLICT`.
- **Immutability:** PostgreSQL triggers block all `UPDATE` and `DELETE` on `metat5_ledger_entries`, `metat5_deals`, and `metat5_audit_logs`.
- **Connected Account Sync:** `connected_accounts.balance` is kept synchronized with `metat5_accounts.allocated_balance` inside the same database transaction on every settled PnL, commission, swap, or stop-out.

---

## 8. Common Error Codes

| HTTP | Code | Meaning |
| --- | --- | --- |
| `400` | `INVALID_VOLUME`, `VOLUME_BELOW_MIN`, `VOLUME_ABOVE_MAX`, `INVALID_VOLUME_STEP`, `INVALID_SL`, `INVALID_TP`, `INVALID_TRIGGER_PRICE`, `INVALID_IDEMPOTENCY_KEY` | Request failed broker spec validation. |
| `401` | `INVALID_CREDENTIALS`, `INVALID_KEY_ID`, `INVALID_SIGNATURE`, `NONCE_REPLAYED`, `TICKET_EXPIRED`, `TICKET_ALREADY_REDEEMED` | Auth failure. |
| `403` | `ACCOUNT_OWNERSHIP_MISMATCH`, `ACCOUNT_NOT_ACTIVE`, `USER_ACCOUNT_INACTIVE`, `USER_ACCOUNT_LOCKED`, `TRADING_SUSPENDED` | Permission/status restriction. |
| `404` | `ACCOUNT_NOT_FOUND`, `SYMBOL_NOT_FOUND`, `ORDER_NOT_FOUND`, `POSITION_NOT_FOUND` | Resource does not exist. |
| `409` | `INSUFFICIENT_MARGIN`, `STALE_PRICE`, `MARKET_CLOSED`, `SLIPPAGE_EXCEEDED`, `IDEMPOTENCY_KEY_CONFLICT`, `POSITION_ALREADY_CLOSED`, `ORDER_NOT_PENDING` | Business state / execution conflict. |
| `429` | `RATE_LIMITED` | Too many direct-login or order requests. |
| `503` | `METAT5_NOT_CONFIGURED`, `QUOTE_UNAVAILABLE`, `DATABASE_UNAVAILABLE` | Integration, live quote feed, or database temporarily unavailable. |
| `500` | `DATABASE_SCHEMA_ERROR` | Required PostgreSQL migration/column missing (cooled down 15s to protect Neon compute). |

---

## 9. Exact Key JSON Request / Response Schemas

### `POST /api/integrations/metat5/auth/verify-credentials` (`TRADE_DERIV_AUTH_LOGIN_PATH`)
```json
// Request
{ "email": "trader@example.com", "password": "••••••", "accountRef": "MT5A_optional", "isVirtual": false }

// Response 200
{
  "ok": true,
  "user": { "userId": 42, "email": "trader@example.com", "fullName": "Jane Doe", "country": "Kenya", "status": "active", "emailVerified": true },
  "accounts": [{ "id": 7, "metat5AccountRef": "MT5A_...", "externalUserId": 42, "connectedAccountId": 12, "externalLoginId": "MT5-10001", "accountType": "mt5_standard", "walletBucket": "mt5_standard", "currency": "USD", "isVirtual": false, "status": "active", "leverage": 1000, "allocatedBalance": 500, "reservedMargin": 0, "availableBalance": 500, "unrealizedPnl": 0, "equity": 500, "syncSequence": 1, "lastSyncedAt": null, "lastReconciledAt": null, "updatedAt": "2026-12-30T14:25:00.000Z" }],
  "primaryAccount": { "id": 7, "metat5AccountRef": "MT5A_...", "walletBucket": "mt5_standard", "currency": "USD", "isVirtual": false, "allocatedBalance": 500, "equity": 500 },
  "stream": { "token": "<hs256-jwt>", "expiresAt": "2026-12-30T14:30:00.000Z", "expiresInSeconds": 300 }
}
```

### `POST /api/integrations/metat5/accounts/:accountRef/orders` (`Idempotency-Key` required)
```json
// Request (MARKET or BUY_LIMIT / SELL_LIMIT / BUY_STOP / SELL_STOP)
{
  "externalUserId": 42,
  "symbol": "frxEURUSD",
  "orderType": "MARKET",
  "side": "BUY",
  "volume": 0.5,
  "requestedPrice": 1.1001,
  "slippageMaxPoints": 20,
  "sl": 1.095,
  "tp": 1.11,
  "comment": "terminal order"
}

// Response 201
{
  "ok": true,
  "idempotentReplay": false,
  "order": { "orderUid": "m5ord_...", "status": "filled", "orderType": "MARKET", "side": "BUY", "volume": 0.5, "executedPrice": 1.1001 },
  "position": { "positionUid": "m5pos_...", "status": "open", "openVolume": 0.5, "openPrice": 1.1001, "marginRequired": 55.01, "sl": 1.095, "tp": 1.11 },
  "deal": { "dealUid": "m5deal_...", "dealType": "open", "commission": 1.75, "grossPnl": 0, "netPnl": -1.75, "balanceAfter": 498.25 },
  "account": { "metat5AccountRef": "MT5A_...", "allocatedBalance": 498.25, "reservedMargin": 55.01, "freeMargin": 443.24, "equity": 498.25 },
  "quote": { "symbol": "frxEURUSD", "bid": 1.1, "ask": 1.1001, "spread": 0.0001, "epoch": 1798640000, "source": "deriv_ws" }
}
```

### `POST /api/integrations/metat5/accounts/:accountRef/positions/:positionId/close`
```json
// Request (omit volume for full close; provide volume < openVolume for partial close)
{ "externalUserId": 42, "volume": 0.25 }
```

### `GET /api/integrations/metat5/accounts/:accountRef/snapshot`
Returns `{ ok, account, openPositions, pendingOrders, recentDeals, latestEventSeq, serverTime }`.

### `GET /api/integrations/metat5/accounts/:accountRef/events?sinceSeq=<n>`
Returns `{ ok, accountRef, sinceSeq, events: [{ eventSeq, accountSeq, eventUid, eventType, payload, createdAt }] }`.

---

## 10. Render Free & Neon Scale-to-Zero Operational Limitations (Important)

- **Demand-Driven Background Design (No Fake Keep-Alive Pings):** TRADE DERIV intentionally uses **zero** fake keep-alive pings, self-generated WebSocket traffic, or idle DB polling.
  - Deriv public WebSocket opens lazily **only** when a TRADE DERIV user, METAT5 terminal subscriber, or open/pending CFD position requires live quotes.
  - The broker risk/SL/TP/pending-order/swap monitor executes **zero database queries** when no open positions or pending orders exist (`hasActiveExposure === false`).
- **What Is Safe During METAT5 Terminal Disconnect or Browser Close:**
  - All balances, positions, pending orders, deals, ledger entries, and event outbox rows are persisted transactionally in PostgreSQL.
  - While the TRADE DERIV server process is running, SL/TP triggers, pending orders, margin calls, stop-out liquidations, and swap rollovers continue server-side even if METAT5 closes or loses connectivity. On reconnect, METAT5 catches up gaplessly via `sinceSeq`.
- **Honest Limitation on Sleeping Render Free / Process Restarts:**
  - If TRADE DERIV runs on a **Render Free** web service that spins down due to inactivity (or during a deploy/restart), **no in-process monitor can guarantee uninterrupted 24/7 SL/TP execution, stop-out liquidation, or UTC swap rollover while the container is asleep or stopped.**
  - Upon wakeup, the server checks once for active exposure, re-engages the monitor, and executes idempotent swap/risk evaluation using current live quotes (gap slippage may occur relative to prices missed during sleep).
  - **Production requirement for live real-money CFD protection:** Deploy TRADE DERIV on an **always-on Render plan** (e.g., Starter or higher, matching `render.yaml`) with Neon pooled runtime URL (`DATABASE_URL`) and optional direct migration URL (`DATABASE_URL_DIRECT`).

