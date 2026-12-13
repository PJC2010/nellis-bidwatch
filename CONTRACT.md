# API contract

All responses are JSON; errors are `{error: string}` with a non-2xx status. Mutation responses return the complete AppState defined in shared/types.ts unless noted. All money fields are integer USD cents. By default the workspace is a simulator over demo listings. Live mode is opt-in via `NELLIS_MODE=live` on the server; `AppState.mode` and `AppState.live` report which mode is active. Seed listings are explicitly demo listings (`isDemo: true`, `productId: null`). Initial pool is $0, no selected pickup locations, tax rate unset.

- GET /api/state → AppState
- POST /api/pool/replenish `{amountCents: number}` → state; adds to a fixed lifetime pool, no periodic resets.
- PATCH /api/settings partial Settings → state. Selected locations are editable string array, including custom names. Tax rate basis points means 825 = 8.25%. Bid window defaults 120 seconds. Must not change tax rate while reservations exist. Paused prevents new submissions, not accepted proxy activity.
- POST /api/watches `{listingId: string}` → state; watch without bidding.
- DELETE /api/watches/:listingId → state; only unsubmitted watches can be removed.
- POST /api/watches/:listingId/arm `{allInCapCents: number}` → state; approve individually, reserve full cap atomically, calculate fee-inclusive max, enforce selected location and configured tax.
- POST /api/watches/:listingId/disarm `{}` → state; only before submission, release reservation.
- POST /api/searches `{name:string,keywords:string,maxBidCents:number|null,conditions:string[],enabled:boolean}` → state
- DELETE /api/searches/:id → state
- POST /api/simulation/:listingId `{action:'closing_soon'|'competing_bid'|'close'}` → state. Explicit demo controls: closing_soon moves close to 90 seconds, competing_bid adds $1 and applies late extension, close settles simulation. None are real site actions.
- POST /api/simulation/reset `{}` → state. Refreshes sample auctions and clears the watchlist only when no commitments remain; retains funding, spending, preferences, saved searches, and activity; preserves live listings. Register before the parameterized simulation route.

## Live endpoints (inert with 409 unless NELLIS_MODE=live)

- POST /api/live/search `{query: string, locationNames?: string[]}` → `{hits: [{productId, title, condition, locationName, closeTimeMs, photoUrl, retailPriceCents}]}`. Queries the public Nellis Algolia index of currently open lots; close times are absolute epoch milliseconds.
- POST /api/live/add `{productId: string}` → state. Fetches the live product page, adds or refreshes the listing (`id: live-<productId>`, `isDemo: false`, `productId` set, `live` observation block set), and adds it to the watchlist. No bid is approved by this call.
- POST /api/live/connect `{}` → state. Signs the server-configured Nellis account in (form POST to /login; session cookies persist across restarts). Reports the true outcome, including credential rejection and network blocks.
- POST /api/live/disconnect `{}` → state. Forgets the session; approved lots stop submitting new bids until reconnected.
- POST /api/live/stop `{stopped: boolean}` → state. Persistent emergency stop for new live submissions; survives restarts and never cancels an accepted maximum bid.

Live listing semantics: `arm`/`disarm`/watch routes are unchanged and apply to live lots. The live worker observes each active live lot roughly every 10 seconds, follows deadline extensions, claims exactly one attempt per lot inside the configured bidding window, records the attempt before sending, and resolves it from the site's reply. A missing or ambiguous reply keeps the reservation held and marks the lot for review; it is reconciled from the live bid history, never blindly retried. Settlement uses the observed final state: a signed-in bid history is authoritative; otherwise an accepted maximum that survived to the final price is treated as won. The Nellis invoice remains the final authority on cost.

Frontend polls state every 5 seconds and shows server-relative countdowns. Supports Discover, Watchlist, Budget, Activity, Settings. Alert history remains available when SMTP is unconfigured. In Settings, email can be configured for notifications but sending needs SMTP environment setup; never claim delivery without SMTP success. Saved search alerts never automatically arm a lot.
