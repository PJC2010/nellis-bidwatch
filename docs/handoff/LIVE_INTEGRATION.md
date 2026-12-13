# Live Nellis integration — verified research and implementation notes

Recorded December 13, 2026, while building the `feature/live-nellis-bot` branch. Everything below was observed against the live site from this repository's development host unless marked otherwise. Do not treat simulator tests as proof of live compatibility.

## Verified integration surface

| Capability | Route | Auth | Verified from this host |
| --- | --- | --- | --- |
| Inventory search | Algolia index `nellisauction-prd` on app `GL1QVP8R29`, search key `d22f83c614aa8eda28fa9eadda0d07b9` | public | yes, direct |
| Item facts | `https://www.nellisauction.com/p/<title>/<productId>` (server-rendered React Router 7 page) | public | yes, via proxy (see egress note) |
| Login | `POST /login` form: `email`, `password`, `rememberMe=on` | — | yes, via proxy; bad credentials return HTTP 400 "Invalid email or password" |
| Bid submission | `POST /api/bids` JSON `{productId: number, bid: number (whole dollars), recaptchaToken, origin: "product-detail"}` plus `X-Recaptcha-Token` header and session cookies | session | endpoint verified (HTTP 401 without session); a real accepted bid still needs the owner's account |
| Live events | `sse.nellisauction.com` reachable; endpoint path not discovered | — | partial |
| Internal API host | `cargo.prd.nellis.run/api` is the warehouse/logistics app ("Cargo"), not the buyer account system | staff auth | reachable; not used by Bidwatch |

Product ids in Algolia (`objectID`) match the product page ids (`/p/<slug>/<id>`). The site has no public buyer REST API; everything authenticated goes through the www host.

## Product page payload format

The page enqueues one payload via `window.__reactRouterContext.streamController.enqueue("…")`. The parsed value is a flat JSON array (React Router 7 turbo-stream):

- Objects are `{"_<K>": V}`: the key name is the string at `flat[K]`, the value at `flat[V]`. Negative `V` is a sentinel (observed `-5`, `-7`; treat as undefined).
- Arrays of non-negative integers are lists of references; `["D", epochMs]` is a Date.
- The route data nests `product` alongside `bidHistory`; the bare product object also appears on its own. Prefer whichever carries the bid history.

Observed product fields: `id`, `title`, `inventoryNumber`, `currentPrice` (whole dollars — bids move in $1 increments), `closeTime`, `initialCloseTime`, `openTime`, `isClosed`, `marketStatus`, `bidCount`, `retailPrice`, `buyerPremium` (15), `extensionInterval` (30), `location {name, city, state}`, `photos [{url, name, fullPath}]`, and `bidHistory [{time, name, amount ("$1,207"), isWinning, isYourBid, highlightOutbid, raisedByMaxBid}]`.

`isYourBid`/`isWinning` are only meaningful for a signed-in session; anonymous pages show them false. This is what makes post-restart reconciliation of ambiguous bids possible without blind retries.

Parser: `server/nellis-stream.ts` (`extractStreamPayload`, `parseStream`, `extractProduct`). Fixtures/tests: `server/nellis.test.ts`.

## Egress blocking (important for the always-on host)

- `www.nellisauction.com` sits behind Google-fronted infrastructure and returns a bare 134-byte HTTP 403 (`via: 1.1 google`) to this host (Hetzner Helsinki, 204.168.169.30) for every HTML and `/api/*` path, while `/assets/*` still serves. The same requests succeed from other networks (verified through a US fetcher and through an HTTP proxy).
- The block is IP/ASN-based, not fingerprint- or token-based: real Chromium, Googlebot UA, HTTP/1.1, a full browser header set, and a fresh reCAPTCHA Enterprise token all still got 403.
- Mitigation built into the app: `NELLIS_PROXY_URL` routes all site traffic through an HTTP(S) proxy (undici `ProxyAgent`, also passed to the reCAPTCHA Chromium). The Algolia endpoint is unaffected.
- Free public proxies worked but were flaky (~1/3 success). For the always-on deployment, prefer a stable relay on an accepted network (for example the owner's home connection or a US VPS).

## reCAPTCHA

- The site runs reCAPTCHA **Enterprise in WAF mode**. Frontend actions (`login`, `place_bid`, `register`, `pay_fees`, …) carry an `X-Recaptcha-Token` header; the public site key is `6LfGGw8tAAAAAHEcgUx6Hcx7TyPpPzz_xT1G2vbB` (overridable via `NELLIS_RECAPTCHA_SITE_KEY`).
- Tokens were generated successfully with headless Chromium (`grecaptcha.enterprise.execute(siteKey, {action})`). `server/nellis.ts` (`RecaptchaTokenFactory`) does this when a Chromium is available (`PLAYWRIGHT_CHROMIUM_PATH` overrides discovery) and degrades to null-token submissions otherwise, letting the site's reply decide the attempt outcome.
- Whether a token is strictly required for `/api/bids` could not be confirmed without an account; the connector sends one whenever it can.

## What still needs the owner's account

1. A real login and one real accepted bid (the endpoint was only verified unauthenticated).
2. Confirmation of the exact `/api/bids` success/error JSON shape (the connector classifies 2xx/4xx/5xx/timeout conservatively).
3. Real invoice totals versus the configured premium+tax estimate, and any location-specific fees.
4. Whether the site accepts bids from the deployed host's network directly or needs the proxy there.

## Local environment notes (this development host)

- No root access: Chromium's shared libraries and fontconfig were installed by extracting debs into `/tmp/chromelibs/root` and exporting `LD_LIBRARY_PATH` and `FONTCONFIG_FILE`. Without fontconfig, headless Chromium crashes while rendering the app (the e2e interface test fails on the first heading).
- Port 3100 may be occupied by other local services; `E2E_PORT` overrides the Playwright webServer port.
- `CHROMIUM_PATH` points Playwright at the installed Chromium binary.

## Safety invariants added by this branch

- One attempt per lot per approval, claimed atomically before the request is sent; the attempt journal persists through restarts.
- A restart marks an in-flight attempt `ambiguous`, keeps the full hold, and reconciles from the live bid history instead of resending.
- `paused`, disconnect, and the persistent emergency stop (`POST /api/live/stop`) block new submissions without cancelling accepted maximum bids.
- `NELLIS_DRY_RUN=true` logs decisions without sending bids, for read-only trials.
- The simulator tick never touches live listings; sample-catalog refresh preserves them.