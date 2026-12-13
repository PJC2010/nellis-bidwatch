# API contract

All responses are JSON; errors are `{error: string}` with a non-2xx status. Mutation responses return the complete AppState defined in shared/types.ts. All money fields are integer USD cents. No live Nellis requests or real bids are made by this release. Seed listings are explicitly demo listings. Initial pool is $0, no selected pickup locations, tax rate unset.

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
- POST /api/simulation/reset `{}` → state. Refreshes sample auctions and clears the watchlist only when no commitments remain; retains funding, spending, preferences, saved searches, and activity. Register before the parameterized simulation route.

Frontend polls state every 5 seconds and shows server-relative countdowns. Supports Discover, Watchlist, Budget, Activity, Settings. Alert history remains available when SMTP is unconfigured. In Settings, email can be configured for notifications but sending needs SMTP environment setup; never claim delivery without SMTP success. Saved search alerts never automatically arm a lot.
