# Engineering handoff

## Current status and first actions

The existing application is a polished, persistent **simulation prototype**. Preserve and extend it. The user's most important requested feature—automatic budget-limited bidding on real Nellis auctions—remains unfinished because an accessible, supported integration and current automation permissions have not been verified.

Start in this order:

1. Read the requirements and sourced research in `docs/handoff/CONTEXT_AND_DECISIONS.md`.
2. Inspect `docs/handoff/verification/RESULTS.md`; it records verification from the independent export copy. The repository does not include the archive checksum verifier.
3. Run the app locally using `docs/handoff/LOCAL_SETUP.md`. Use new local credentials and keep simulation labels intact.
4. Inspect current Nellis access and integration options available on the receiving computer. Consult the full current terms and supported interfaces. The Cloud 403 response does not establish whether the user's own browser can access the site.
5. Once access is verified, implement the live connector and ambiguous-outcome reconciliation before enabling real bidding. If access remains blocked, identify the precise missing account/session/documentation/authorization rather than presenting more simulation as completion of the core goal.
6. Configure email and the eventual persistent host after the integration and spending controls are verified.

## Code map

| Area | Files | Notes |
| --- | --- | --- |
| Startup | `server/index.ts` | Node 24+, port 3000, binds `0.0.0.0`; validates Basic auth or explicit proxy trust and SMTP configuration. |
| HTTP and worker | `server/app.ts` | `createApp(options)` factory; Express routes, auth, same-origin writes, input size/rate limits, static frontend, one-second simulator and mail worker. `app.locals.store` / `app.locals.close()` support tests and cleanup. |
| Persistence and auction behavior | `server/store.ts` | `Store`; SQLite WAL; one JSON snapshot in `app_state(id=1, body)`; `BEGIN IMMEDIATE` read-modify-write transactions; pool invariants checked before commit. |
| Money and validation | `server/domain.ts` | Integer cents, positive/safe bounds, 15% premium, tax basis points, conservative rounding, whole-dollar maximum via binary search, settings/search validation. |
| Sample inventory | `server/seed.ts` | Six demo listings with absolute closing timestamps and illustrative remote photos. No real item URLs. |
| Data interfaces | `shared/types.ts` | `AppState`, `Settings`, `Listing`, `Watch`, `SavedSearch`, `Activity`. Mode is literally typed as `simulation`; connection status is `not_connected`. No hidden live-mode switch exists. |
| Interface | `src/App.tsx`, `main.tsx`, `styles.css` | Discover, Watchlist, Spending Pool, Activity, Settings; dialogs; server-relative countdowns; five-second state polling. |
| API reference | `CONTRACT.md` | Endpoint methods and request/response shapes. All mutation success responses return complete `AppState`; errors use `{error: string}`. |
| Tests | `server/*.test.ts`, `tests/*.spec.ts` | 16 backend tests and two end-to-end tests. Browser tests run a separate temporary database and disable SMTP. |
| Build/deployment | `package.json`, lockfile, Vite/TypeScript/Playwright configs, Dockerfile, compose.yaml | Docker restarts one app instance and persists SQLite in a named volume. Permanent deployment has not been performed. |

Paths in the code map are relative to the repository root. The initial implementation had no Git history; this repository starts from that completed prototype.

## Behavior already implemented

- Browse and filter the sample catalog by keywords, condition, category, pickup location, price, or sample discount.
- Watch items without bidding. Individually approve an all-in cap before scheduling any simulated bid.
- Replenish a fixed lifetime spending pool manually. No automatic daily/weekly reset or payment transfer.
- Reserve the entire approved cap atomically, preventing two items from spending the same funds.
- Convert the cap to a simulated whole-dollar native maximum after premium and configured tax.
- Submit once when the item enters its configured final window. Default is 120 seconds; the server supports 30–600 seconds.
- Continue accepted simulated proxy bidding within the maximum, including equal-maximum priority and late extensions.
- Settle wins at actual simulated total cost, releasing unused reservation; release full reservation after a confirmed loss.
- Pause new submissions without pretending to cancel previously accepted maximum bids.
- Save search rules and record matches once per rule/item. Matches do not automatically arm items.
- Store email preferences and queue alerts when SMTP is configured. All messages explicitly identify simulation. SMTP acceptance is distinguished from inbox delivery; an uncertain failure is not blindly retried.
- Refresh expired sample auctions through a guarded Settings action. This clears the sample watchlist and refreshes deadlines while preserving funding, spending, settings, searches, and activity. Outstanding commitments block refresh.
- Persist settings and financial state across process restarts.

## Financial and behavioral invariants to preserve

1. `available = funded - spent - sum(reserved)` must remain nonnegative. All monetary amounts are safe integer cents.
2. Every item requires explicit approval. Recommendations and listing matches never raise or create approved caps.
3. Reserve the full approved cap before a scheduled submission. Reject duplicate active approvals and insufficient funds.
4. Submitted or uncertain commitments retain their reservation through pause, restart, transient outbid status, and UI removal attempts. Release only when final liability is resolved.
5. A pause stops new submissions; a platform's already accepted proxy maximum may continue to bid.
6. Tax changes are blocked while money is reserved. Removing a pickup location disarms unsubmitted approvals but does not undo submitted bids.
7. A win is determined by actual leader/outcome state, not by the mere fact that a bid was submitted.
8. Auction extensions change the authoritative deadline and countdown. A later network reply must not lead to a blind duplicate submission.
9. No UI, email, or event may claim a live bid, live match, or delivered email without evidence of that event.

Simulator fee math is `premium = ceil(bidCents * 15 / 100)`, `subtotal = bid + premium`, `total = subtotal + ceil(subtotal * taxRateBps / 10000)`. The maximum bid is the largest whole-dollar amount whose computed total fits the cap. This is deliberately conservative; actual Nellis tax jurisdiction, invoice rounding, and any additional fees remain to be verified.

## Important limitations and continuation pitfalls

- **No real connector:** There is no Nellis login, live inventory feed, API client, browser bidding driver, or verified remote receipt format. Changing the mode label is not an integration.
- **Simulator atomicity is not remote atomicity:** The simulator persists acceptance and liability in one local transaction. Real remote submissions require a persisted attempt, one in-flight writer per lot/account, acknowledgment and history reconciliation, and a hold on ambiguous exposure. Existing uncertain-state tests exercise local protections, not real network failures.
- **Manual website activity:** The current pool only covers this simulator. A live version must decide how account bids/purchases made directly on Nellis affect the same shared budget. Do not claim an account-wide spending guarantee without accounting for external commitments.
- **Locations and tax:** Pickup names are editable samples, not a verified live location directory. One global simulated tax rate cannot safely stand in for different tax jurisdictions once multiple real pickup locations are used.
- **Recommendations:** Sample comparison prices and the 55%/40% heuristic are unverified. A live personal-use recommendation needs reliable comparisons, condition assessment, fee-inclusive cost, and a clear explanation of assumptions.
- **Email:** SMTP credential fields are only environment variables; no provider is connected. No actual email was sent during tests. Activity reports configured/unconfigured and accepted/unknown states truthfully. Messages marked as sending at restart become unknown/failed without automatic resend.
- **Authentication:** Basic auth is configured at startup. The old Cloud preview used `TRUST_PROXY_AUTH=true` only because the preview gateway already authenticates its owner. The packaged default is false. Do not publish an unauthenticated process.
- **Uptime:** The preview and a sleeping local laptop do not fulfill the always-on requirement. Hosting, HTTPS, backups, monitoring, and an operational runbook remain to be completed.
- **Portability:** `npm start` currently uses a POSIX environment assignment, and E2E assumes a Linux Chromium path. See `docs/handoff/LOCAL_SETUP.md` for precise alternatives. Project dependencies are not bundled.
- **Sample expiration:** Deadlines are absolute. After transfer, sample auctions may already be closed. Use Settings → Refresh sample auctions when no reservations remain. Do not silently reset funding/spending.
- **History retention:** Activity is capped at 500 events. Submitted watches remain in outcome history; the demo refresh clears watches. A live audit trail may require longer-lived, append-only records.
- **Assets:** Remote Unsplash images and Google Fonts require network access. Photos illustrate categories and do not authenticate real item condition or brand.
- **Structure:** Frontend code and CSS are concentrated in a few files. Refactoring for maintainability is optional; do not replace working functionality as a prerequisite to solving live integration.

## Review fixes already incorporated

- Modal focus uses a stable close callback reference so the one-second countdown does not steal keyboard focus.
- The frontend computes cap boundaries with the same integer binary-search approach as the server.
- Already approved/submitted/skipped items do not expose misleading reapproval controls; reservation displays reflect actual reserved funds.
- Settings patch only changed fields and synchronize untouched settings, preventing a stale form from accidentally undoing a global resume.
- Browser/server validation limits were aligned for tax and saved-search names.
- SMTP background errors are contained; email success requires a positive accepted-recipient response.
- Mobile layouts use a single item column on narrow screens with larger text and inputs.

## Next implementation milestones and acceptance criteria

| Milestone | Acceptance evidence |
| --- | --- |
| Local continuation | App opens on the receiving computer with credentials, database persists restart, installed browser tests run or platform setup limitation is documented. |
| Integration feasibility | Current complete terms reviewed; supported access method and account session available; live listing/deadline/fee data observed without claiming unverified capabilities. |
| Live read-only monitoring | Listing updates and extensions tracked accurately, location filters use real locations, search alerts deduplicate, failures/stale data are visible. |
| Real bid adapter | An explicitly authorized item/cap can submit using verified site semantics; acceptance and rejection are distinguished; ambiguous outcomes are reconciled before retry. |
| Shared exposure accounting | Parallel lots, restarts, manual website bids, accepted proxy limits, fees/taxes, and uncertain submissions cannot overcommit the defined pool. |
| Personal-use recommendations | Comparable values are sourced, condition and total cost are included, recommendations remain advisory, and approved limits never change automatically. |
| Email and hosting | A configured provider is validated with an authorized delivery test; private HTTPS service survives restart with persistent state and appropriate observability. |

Do not run a live-money test merely because simulator tests pass. Actual items and budgets must come from the user's then-current choices. A fresh clone starts with no armed items and a zero pool; runtime databases are not tracked.
