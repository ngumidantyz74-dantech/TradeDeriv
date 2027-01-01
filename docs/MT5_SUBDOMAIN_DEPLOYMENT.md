# Consolidated MT5 Terminal Deployment (`mt5.dqianalyser.site`)

TradeDeriv now hosts the consolidated MT5 Web Terminal on the **same Express + PostgreSQL + WebSocket backend** as `app.dqianalyser.site`, with zero cross-service disconnects and strictly additive database migration `013_mt5_terminal_consolidation.sql`.

## 1. DNS Configuration
Point `mt5.dqianalyser.site` to your existing TradeDeriv Render web service:

| Record Type | Host | Target | TTL |
| --- | --- | --- | --- |
| `CNAME` | `mt5` | `<your-render-service>.onrender.com` | Auto / 300 |

*(If using Cloudflare DNS, keep the record DNS-only while Render issues the initial TLS certificate, then enable Proxy with SSL/TLS mode set to **Full (Strict)**.)*

## 2. Render Custom Domain & TLS
1. Open the **tradederiv** Web Service on Render → **Settings** → **Custom Domains**.
2. Click **Add Custom Domain** and add `mt5.dqianalyser.site`.
3. Render automatically provisions and renews the Let's Encrypt TLS certificate once the `CNAME` propagates.
4. No separate Render service or separate database is required.

## 3. Environment Variables
Add these optional variables to the existing **tradederiv** Render service (defaults already derive `mt5.<QUANTUM_DOMAIN>`):

| Variable | Value | Purpose |
| --- | --- | --- |
| `MT5_DOMAIN` | `mt5.dqianalyser.site` | Host detection flag (`isMt5Host`) in `server/config.ts` and `server.ts` |
| `MT5_TERMINAL_PUBLIC_URL` | `https://mt5.dqianalyser.site` | Redirect target for `POST /api/mt5/auth/sso-launch` |
| `ALLOWED_HOSTS` | *(optional)* include `mt5.dqianalyser.site` | Explicitly whitelist if you restrict allowed host headers |
| `CORS_ALLOWED_ORIGINS` | *(optional)* include `https://mt5.dqianalyser.site` | Cross-origin whitelist alongside automatic `isMt5Host` allowance |

All existing variables (`DATABASE_URL`, `JWT_SECRET`, `METAT5_SERVICE_KEY_ID`, `METAT5_HMAC_SECRET`, `BROKER_*`, etc.) remain unchanged and active.

## 4. Shared Backend, Session & WebSocket Architecture
- **Host routing (`server.ts`)**: Requests with `Host: mt5.dqianalyser.site` (or path `/mt5`) inject `window.__MT5_HOST__ = true` into `index.html`, routing the SPA directly to `<Mt5TerminalApp />`.
- **Direct MT5 login**: `POST /api/mt5/auth/login` verifies `login`, `server`, and `password` against salted Argon2id/bcrypt hashes (`metat5_accounts.mt5_password_hash` or user account `password_hash`) and issues the `HttpOnly` `td_mt5_session` cookie (clearing any prior MT5 session cookie first) plus an in-memory Bearer fallback token.
- **CFDs one-click SSO handoff**: `POST /api/mt5/auth/sso-launch` mints a 90-second single-use SHA-256 ticket in `metat5_sso_tickets` scoped strictly to the authenticated user's `metat5_account_ref`. `POST /api/mt5/auth/sso-redeem` atomically marks it `redeemed`, strips the hash fragment from the URL bar, and sets a fresh `td_mt5_session` cookie.
- **Reverse-proxy headers**: `app.set('trust proxy', 1)` is already configured so `x-forwarded-proto: https` marks cookies `Secure` and `SameSite=Lax` on first-party hosts (`app.dqianalyser.site`, `mt5.dqianalyser.site`).
- **Live streaming**: Both hosts share `/ws/metat5`, authenticated via short-lived stream tokens minted by `POST /api/mt5/stream-token`.
- **Cross-user ownership**: Every terminal endpoint filters strictly by `user_id` + `metat5_account_ref` and returns `403 ACCOUNT_OWNERSHIP_MISMATCH` on foreign access attempts.

## 5. Verification Checklist After Deploy
1. Confirm `GET https://app.dqianalyser.site/api/health` reports `appliedMigrationsCount >= 13` (including `013_mt5_terminal_consolidation.sql`).
2. Confirm `GET https://mt5.dqianalyser.site/api/mt5/brokers` returns `Deriv (SVG) LLC` and `Deriv.com Limited` servers.
3. Open `https://mt5.dqianalyser.site/` and verify the dark MT5 login screen loads cleanly with zero redirect loops.
4. Launch CFDs → Trade from `https://app.dqianalyser.site` and verify single-use SSO handoff opens the matching Demo/Real account.
5. Open Admin Panel → **MT5 Terminal** tab and verify CRUD operations across Accounts, Brokers/Servers, Instruments, Positions/Orders, Audit Logs, and Broker Notices.

## 6. Consolidated File Inventory (Zero Deletions)
### Added
- `server/migrations/013_mt5_terminal_consolidation.sql`
- `server/routes/mt5-terminal.ts`
- `server/routes/admin-mt5.ts`
- `src/components/mt5-terminal/mt5-types.ts`
- `src/components/mt5-terminal/mt5-utils.ts`
- `src/components/mt5-terminal/Mt5LoginView.tsx`
- `src/components/mt5-terminal/Mt5Drawer.tsx`
- `src/components/mt5-terminal/Mt5QuotesView.tsx`
- `src/components/mt5-terminal/Mt5ChartsView.tsx`
- `src/components/mt5-terminal/Mt5OrderDrawer.tsx`
- `src/components/mt5-terminal/Mt5TradeView.tsx`
- `src/components/mt5-terminal/Mt5HistoryView.tsx`
- `src/components/mt5-terminal/Mt5MessagesView.tsx`
- `src/components/mt5-terminal/Mt5TerminalApp.tsx`
- `src/components/AdminMt5Tab.tsx`
- `scripts/verify-mt5-consolidated.ts`
- `docs/MT5_SUBDOMAIN_DEPLOYMENT.md`

### Modified (Strictly Additive)
- `server/db.ts` (registered migration `013`)
- `server/config.ts` (`mt5Domain`, `mt5TerminalPublicUrl`, `isMt5Host`)
- `server/middleware/auth.ts` (`MT5_SESSION_COOKIE`, `getMt5CookieOptions`, `signMt5SessionToken`)
- `server/routes/admin.ts` (mounted `adminMt5Router`)
- `server.ts` (CORS, `injectMt5HtmlMeta`, `/api/mt5/*` mount, `/mt5` + `mt5.*` SPA routing)
- `src/App.tsx` (`isMt5Host` / `isMt5Path` lazy route to `Mt5TerminalApp`)
- `src/pages/CfdsHub.tsx` (consolidated `/api/mt5/auth/sso-launch` handoff)
- `src/pages/AdminMISPage.tsx` (mounted `AdminMt5Tab` under `MT5 Terminal` nav item)
- `render.yaml` (added `MT5_DOMAIN` and `MT5_TERMINAL_PUBLIC_URL`)
- `scripts/verify-db-schema-compat.ts` (updated expected migration count `12 → 13`)

### Deleted
- **None** (all migrations `001–012`, legacy routes, HMAC S2S v2, Quantum, dBot, wallet, and broker-authoritative engine remain intact).
