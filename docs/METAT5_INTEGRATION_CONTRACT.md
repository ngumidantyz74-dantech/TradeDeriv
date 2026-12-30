# TRADE DERIV ↔ METAT5 Canonical Integration Contract (v1)

> **Status:** Authoritative TRADE DERIV-side v1 contract.  
> **Note:** `docs/METAT5_INTEGRATION_CONTRACT.md` was not present in the imported workspace at integration start, so this file establishes the exact canonical contract implemented on TRADE DERIV. Share this document verbatim with the separate METAT5 repository (`https://metat5.onrender.com`).

---

## 1. Architecture & Authority Boundaries

1. **TRADE DERIV** (`app.dqianalyser.site` / primary repository) is the **sole authoritative source** of:
   - User identity & authentication
   - CFD account ownership & account status
   - Real and existing demo wallet balances & allocated CFD capital
   - Append-only financial ledgers, idempotency records, and reconciliation audit logs
2. **METAT5** (`https://metat5.onrender.com`) is the **internal CFD trading terminal** responsible for:
   - Redeeming single-use SSO tickets from TRADE DERIV
   - Order execution, open positions, margin utilization, and unrealized PnL calculation
   - Reporting margin/equity updates and reconciliation snapshots back to TRADE DERIV
3. **Official Deriv** is strictly a **public market-data and chart provider**. Official Deriv accounts, balances, cashier, and execution MUST NEVER be used as the source of internal CFD funds.
4. **Zero Fake / Synthetic Capital:** Neither platform may fabricate balances, inject automatic demo capital, or bypass actual TRADE DERIV wallet availability during CFD allocation or withdrawal.

---

## 2. Exact Environment Variables

### TRADE DERIV (Render)
| Variable | Required | Description |
| --- | --- | --- |
| `METAT5_BASE_URL` | Yes (to enable) | Base HTTPS URL of METAT5 (`https://metat5.onrender.com`). No trailing slash. |
| `METAT5_HMAC_SECRET` | Yes (to enable) | High-entropy shared secret (minimum 32 bytes / 64 hex chars). Must match METAT5 identically. Never expose to frontend. |
| `METAT5_SERVICE_KEY_ID` | Optional | Service key identifier (defaults to `metat5-primary`). |
| `METAT5_SSO_CALLBACK_PATH` | Optional | Path on METAT5 handling SSO ticket redemption (defaults to `/sso/callback`). |
| `METAT5_SSO_TICKET_TTL_SECONDS` | Optional | Ticket lifetime in seconds, clamped `30..300` (defaults to `90`). |
| `METAT5_ALLOWED_ORIGINS` | Optional | Comma-separated allowed METAT5 origins for browser CORS if needed. |

### METAT5 (Separate Render Service)
| Variable | Required | Description |
| --- | --- | --- |
| `TRADEDERIV_BASE_URL` | Yes | Base HTTPS URL of TRADE DERIV (e.g. `https://app.dqianalyser.site`). |
| `METAT5_HMAC_SECRET` | Yes | Exact same shared secret as TRADE DERIV `METAT5_HMAC_SECRET`. |
| `METAT5_SERVICE_KEY_ID` | Optional | Must match TRADE DERIV `METAT5_SERVICE_KEY_ID` (defaults to `metat5-primary`). |

---

## 3. Service-to-Service Authentication (HMAC-SHA256)

Every server-to-server call from METAT5 to TRADE DERIV MUST include these headers:

| Header | Format | Rules |
| --- | --- | --- |
| `X-MetaT5-Key-Id` | string | Must match configured `METAT5_SERVICE_KEY_ID`. |
| `X-MetaT5-Timestamp` | integer Unix seconds | Must be within `±300` seconds of TRADE DERIV server clock. |
| `X-MetaT5-Nonce` | URL-safe string (`[A-Za-z0-9_-]{16,128}`) | Must be unique per `(key_id, nonce)`. Persisted for 10 minutes; replayed nonces return `401 NONCE_REPLAYED`. |
| `X-MetaT5-Signature` | `v1=<lowercase-hex>` (raw 64-char hex also accepted) | Constant-time verified HMAC-SHA256 using `METAT5_HMAC_SECRET`. |

### Canonical String to Sign (UTF-8, `\n`-joined)

```
<UPPERCASE_HTTP_METHOD>
<EXACT_PATH_WITH_QUERY_STRING>
<X-MetaT5-Timestamp>
<X-MetaT5-Nonce>
<LOWERCASE_SHA256_HEX_OF_RAW_UTF8_BODY>
```

Example for `POST /api/integrations/metat5/sso/redeem`:
```
POST
/api/integrations/metat5/sso/redeem
1735560000
a1b2c3d4e5f6g7h8i9j0k1l2
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

- For `GET` requests or empty bodies, hash `""` (`e3b0c442...b855`).
- `EXACT_PATH_WITH_QUERY_STRING` is `req.originalUrl` (path starting with `/api/integrations/metat5/...`, including any `?query=...`).
- Failed/missing configuration fails closed with `503 METAT5_NOT_CONFIGURED`.

---

## 4. SSO Launch & Ticket Lifecycle

1. **Ticket Creation (Browser → TRADE DERIV)**
   - Authenticated user triggers `POST /api/integrations/metat5/sso/tickets`.
   - TRADE DERIV validates the user is `active`, not locked, not trading-suspended, and owns the target CFD account.
   - Generates a 32-byte cryptographically random ticket (`td_sso_<base64url>`).
   - Stores **only** `SHA-256(ticket)` in `metat5_sso_tickets` (`status = 'issued'`, `expires_at = NOW() + TTL`).
   - Returns `launchUrl` using URL fragment to keep the raw ticket out of HTTP `Referer` headers and proxy access logs:
     ```
     https://metat5.onrender.com/sso/callback#ticket=<raw_ticket>&account=<metat5_account_ref>
     ```
2. **Ticket Redemption (METAT5 Server → TRADE DERIV)**
   - METAT5's `/sso/callback` page immediately reads `ticket` from `window.location.hash`, clears the hash with `history.replaceState`, and posts it to METAT5's backend.
   - METAT5's backend makes a **signed** `POST /api/integrations/metat5/sso/redeem`.
   - TRADE DERIV atomically executes:
     ```sql
     UPDATE metat5_sso_tickets
     SET status = 'redeemed', redeemed_at = NOW(), redeemed_by_key_id = $2
     WHERE ticket_hash = $1 AND status = 'issued' AND expires_at > NOW()
     RETURNING *
     ```
   - Single-use guaranteed even under concurrent requests. Any replay, expiry, or revocation fails with `401`.
3. **Ticket Revocation**
   - Owner/admin user: `POST /api/integrations/metat5/sso/tickets/:ticketId/revoke`
   - Service-to-service: `POST /api/integrations/metat5/sso/revoke`

---

## 5. Endpoint Catalog

### A. User-Authenticated Endpoints (TRADE DERIV session cookie)

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/integrations/metat5/config` | Safe public-to-authenticated-user integration status (`enabled`, `terminalUrl`, `callbackPath`, `ticketTtlSeconds`). Never exposes secrets. |
| `GET` | `/api/integrations/metat5/accounts` | Lists authenticated user's mapped CFD accounts and live balance snapshots. |
| `POST` | `/api/integrations/metat5/sso/tickets` | Issues single-use SSO launch ticket bound to authenticated user & CFD account. |
| `POST` | `/api/integrations/metat5/sso/tickets/:ticketId/revoke` | Revokes caller's unredeemed ticket. |
| `POST` | `/api/integrations/metat5/allocations` | Atomic, idempotent transfer FROM user's TRADE DERIV wallet INTO mapped CFD account. |
| `POST` | `/api/integrations/metat5/withdrawals` | Atomic, idempotent transfer FROM mapped CFD account BACK TO user's TRADE DERIV wallet. |
| `GET` | `/api/integrations/metat5/ledger` | Paginated append-only CFD ledger entries for authenticated user. |

### B. Service-to-Service Endpoints (HMAC-SHA256 required)

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/integrations/metat5/sso/redeem` | Atomically redeems single-use ticket and returns authoritative user + CFD account + balance snapshot. |
| `POST` | `/api/integrations/metat5/sso/revoke` | Revokes an unredeemed ticket by `ticketId` or raw `ticket`. |
| `GET` | `/api/integrations/metat5/accounts/:accountRef` | Returns account identity mapping, status, and balance snapshot. |
| `GET` | `/api/integrations/metat5/accounts/by-user/:externalUserId` | Lists all mapped CFD accounts for a TRADE DERIV user ID. |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/allocations` | Service-initiated atomic, idempotent allocation from real TRADE DERIV wallet. |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/withdrawals` | Service-initiated atomic, idempotent withdrawal back to TRADE DERIV wallet. |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/margin-sync` | Monotonic update of `reservedMargin`, `unrealizedPnl`, and `equity`. |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/reconcile` | Reconciles METAT5 snapshot against TRADE DERIV's append-only ledger sum (`SUM(signed_amount)`). |
| `POST` | `/api/integrations/metat5/accounts/:accountRef/status` | Updates risk status (`active` or `frozen`) without overriding admin locks. |
| `GET` | `/api/integrations/metat5/accounts/:accountRef/ledger` | Paginated append-only ledger entries for an account. |
| `GET` | `/api/integrations/metat5/reconciliation/reports` | Recent reconciliation reports (filterable by `accountRef`, `status`, `limit`). |

---

## 6. Idempotency & Balance Rules

- Every allocation and withdrawal **MUST** provide an `Idempotency-Key` header (or `idempotencyKey` JSON field), `8..128` characters (`[A-Za-z0-9._:-]+`).
- **Same key + same request fingerprint** → returns the exact original HTTP status and JSON response without moving funds again (`idempotentReplay: true`).
- **Same key + different payload** → returns `409 IDEMPOTENCY_KEY_CONFLICT`.
- **Available Balance Formula:**
  ```
  availableBalance = round2(max(0, allocatedBalance - reservedMargin))
  ```
- **Allocation checks:**
  - Amount must be finite, positive (`>= 0.01`, `<= 1,000,000`).
  - Debits actual TRADE DERIV source wallet (`main_usd` or the account's matching `mt5_standard`/`mt5_gold` bucket) inside a `SELECT ... FOR UPDATE` transaction.
  - Rejects with `409 INSUFFICIENT_WALLET_BALANCE` if wallet balance < amount.
  - Rejects if user is not `active`, account is `frozen`/`closed`/`suspended`, or `balance_locked_by_admin` is true.
- **Withdrawal checks:**
  - Rejects with `409 INSUFFICIENT_AVAILABLE_BALANCE` if `amount > allocatedBalance - reservedMargin`.
  - Rejects if account is `frozen`/`closed`/`suspended`, user is suspended, or `balance_locked_by_admin` is true.
  - Credits TRADE DERIV destination wallet (`main_usd` by default, matching `is_virtual` mode).
- **Append-Only Ledgers:**
  - `metat5_ledger_entries` and `metat5_audit_logs` are protected by PostgreSQL triggers that reject every `UPDATE` and `DELETE`.
- **Reconciliation:**
  - Never silently overwrites authoritative TRADE DERIV ledger balances. Records `driftAmount = reportedBalance - ledgerBalance` and marks `matched` (`|drift| <= 0.01`) or `drift_detected`.
