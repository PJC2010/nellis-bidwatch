# Bidwatch

A private auction companion for Nellis Auction, built around individually approved lots, a manually replenished spending pool, and personal-use bargains.

Bidwatch runs in one of two modes:

- **Simulation (default).** Sample listings, simulated auctions, no real bids. The app stores settings, saved searches, reservations, spending, and activity in SQLite.
- **Live (opt-in, `NELLIS_MODE=live`).** A real connector against nellisauction.com: live inventory search, per-lot monitoring with deadline extensions, and native maximum-bid submission for lots you approve. See [Live Nellis integration](#live-nellis-integration).

Email notifications are delivered only after SMTP is configured and notifications are enabled in Settings.

For continuing development with Codex, start with the [handoff guide](docs/handoff/README.md) and its [ready-to-paste prompt](docs/handoff/NEXT_AGENT_PROMPT.md). Application code lives at this repository's root. Runtime databases, credentials, dependencies, and generated artifacts are excluded from Git.

## Run locally

Requires Node.js 24 or later.

```sh
npm ci
npm run build
cp .env.example .env
```

Set `APP_USERNAME` and a strong `APP_PASSWORD` in `.env`, then run:

```sh
NODE_ENV=production node --env-file=.env --import tsx server/index.ts
```

Visit `http://localhost:3000`. Use HTTPS for any remotely accessible deployment. `TRUST_PROXY_AUTH=true` skips the app's Basic authentication and is only appropriate when an authenticated proxy already restricts access to the owner; it is used for this task's private Cloud preview. Never expose that configuration directly to the public internet.

For development, run `npm run dev:server` with the same environment configuration and `npm run dev` in a second terminal. Vite proxies `/api` to port 3000.

## Try a complete auction

1. In **Settings**, choose pickup locations and enter the applicable sales tax rate. Locations and tax are initially unset. Names in the sample catalog are illustrative; custom location names can be added.
2. In **Spending pool**, add a simulated allocation. This records a budget; it does not transfer money or charge a payment method. The pool never resets on a schedule.
3. Find a sample item, add it to your watchlist, and approve an all-in spending cap. This reserves that amount from the shared pool.
4. In **Watchlist**, use the explicit simulation controls to bring the auction into the final 90 seconds, introduce a competing bid, and finish the auction.
5. Check **Activity** and **Spending pool** for the result. A simulated win converts the actual total into spent funds and releases the unused reservation. A simulated loss releases the reservation.

After auctions expire, **Refresh sample auctions** in Settings restarts the sample catalog and clears its watchlist. This is available only when no funds remain reserved. Your funding, spending, settings, searches, and activity remain intact.

Saved searches produce matching-item alerts; they never approve bids. Search filters and recommended bargain prices are tools for personal-use decisions, not guaranteed valuations. Sample comparison prices are not verified retail or resale values.

## Bidding and budget behavior

- Every item requires explicit approval. The app never increases an approved cap automatically.
- The full all-in cap is reserved atomically before scheduling a bid. Funding, settled costs, and outstanding reservations determine the amount available for other items.
- The simulator computes a whole-dollar native bid maximum that fits the cap after a 15% buyer premium and the configured tax. Both additions are conservatively rounded upward to cents. Real invoice rounding and any additional mandatory fees must be verified before live integration.
- A single maximum bid is submitted when the auction enters the configured window (120 seconds by default). Simulated proxy bids respond to competitors within that maximum.
- Bids in the last 30 seconds extend the simulated closing time by 30 seconds.
- Pausing stops new maximum-bid submissions. It cannot undo accepted proxy bids; existing simulated proxy commitments continue and retain their reservations.
- Submitted watches remain as outcome history; their reservations are held until final settlement. Changing the tax rate is also blocked while reservations exist.
- The simulated balance does not include any purchases or bids made directly on the real Nellis website.

## Email alerts

Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` on the server. SMTP credentials never enter the browser. Port 587 generally uses STARTTLS with `SMTP_SECURE=false`; port 465 generally uses `SMTP_SECURE=true`.

Set the recipient and enable email in Settings. Messages in this release are explicitly labeled **Simulation**. Without SMTP configuration, notifications remain available in Activity and the app reports that delivery is not configured. No email was sent during automated verification.

## Always-on deployment

The task's Cloud preview is a development preview, not a guaranteed always-on hosting service. For persistent operation, use an always-on machine with Docker and an HTTPS reverse proxy:

```sh
cp .env.example .env
# Fill in authentication and optional SMTP settings before starting.
docker compose up -d --build
```

The container restarts automatically and SQLite data lives in the `bidwatch-data` volume. Keep one application instance per database. Back up the SQLite database with SQLite's backup API or stop the app before copying the volume. Do not delete the data volume when upgrading. The Compose port binds to loopback; terminate HTTPS at your private reverse proxy.

## Live Nellis integration

Live mode is opt-in. Set `NELLIS_MODE=live` plus your Nellis account (`NELLIS_EMAIL`, `NELLIS_PASSWORD`) in `.env` and restart. The workspace then reports `mode: "live"` and the UI shows a live connection card in Settings.

What the connector does (verified against the live site on December 13, 2026):

- **Search:** queries Nellis's public Algolia index (`nellisauction-prd`) for currently open lots. No authentication needed.
- **Monitor:** reads each active lot's server-rendered product page for the current price, closing time, bid count, buyer premium, extension interval, and location. A bid in the final 30 seconds moves the authoritative deadline; the worker follows extensions.
- **Bid:** for an individually approved lot, submits one native maximum bid through `POST /api/bids` inside the configured window (120 seconds by default). The attempt is recorded before it is sent. A lost or ambiguous reply never triggers a blind retry: the reservation stays held and the attempt is reconciled from the live bid history, which carries `isYourBid`/`isWinning` flags for signed-in sessions.
- **Settle:** after close, the observed final state decides the outcome. A signed-in history is authoritative; otherwise an accepted maximum that survived to the final price is treated as won. The Nellis invoice remains the final authority on cost, including any fees beyond the configured premium and tax.
- **Safety:** `paused` and a persistent emergency stop (`POST /api/live/stop`) block new submissions without cancelling accepted maximum bids. `NELLIS_DRY_RUN=true` logs decisions without sending bids.

### Network requirement

nellisauction.com rejects some datacenter IPs with a bare HTTP 403 (observed from a Hetzner Helsinki host; the same requests succeed from other networks). If your host is blocked, set `NELLIS_PROXY_URL` to an HTTP(S) proxy on an accepted network; all site traffic then routes through it. The Algolia search endpoint is not affected.

### Terms

Nellis's terms have historically discouraged automated bidding (§5.3 in an indexed excerpt). This integration is used at the owner's discretion; the app keeps every bid individually approved and capped, and never claims permission it has not been granted.

ReCAPTCHA Enterprise runs in WAF mode on the site. When a local Chromium is available, the connector generates `X-Recaptcha-Token` headers for writes automatically; without Chromium it submits without a token and lets the site's actual reply decide the attempt outcome.

Verified public Nellis help pages:

- [Maximum bids](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007629-what-is-a-max-bid-)
- [Proxy bidding](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007630-what-is-a-proxy-bid-and-how-does-it-work-)
- [30-second bid extensions](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007633-what-are-bid-extensions-)
- [15% buyer premium before tax](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007632-what-is-a-buyer-s-premium-)
- [Earlier maximum bids win ties](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007638-why-did-i-lose-an-item-even-though-my-bid-matched-the-highest-bid-)
- [Bid cancellation requires customer service](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007636-how-do-i-cancel-a-bid-)

## Checks

```sh
npm test
npm run build
npm run test:e2e
```

The financial and scheduler tests use isolated databases and never submit real bids or send email. Browser checks require Chromium at `/usr/bin/chromium`, or set `CHROMIUM_PATH` to its installed executable. They start an isolated server on port 3100 with SMTP disabled. `CONTRACT.md` documents the HTTP interface; `shared/types.ts` defines the shared data model.
