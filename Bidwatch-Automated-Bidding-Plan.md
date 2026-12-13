# Bidwatch automated bidding plan

**Design only · December 12, 2026 · No project or VPS changes**

The goal is to approve a particular lot and an all-in dollar limit once, then have Bidwatch submit one maximum bid near closing. Nellis would handle subsequent proxy bidding. The proposed default is **two minutes before the latest confirmed closing time**. The fixed shared budget would still require manual replenishment.

**The first dependency is permission.** [Nellis’s Terms of Service, §§1.9 and 5.3](https://www.nellisauction.com/terms) prohibit bot bidding and automated interaction, and require written authorization for scraping. Bidwatch has no verified channel for third-party bid submission. A valid account, a public listing link or permission to read inventory would not authorize automated bidding.

You can already use **Bid planner** to record a lot, reserve the all-in cap and import a calendar reminder. At the reminder, open the listing, verify the terms and enter the maximum yourself. [Nellis’s native proxy feature, §§1.4–1.6](https://www.nellisauction.com/terms) then bids up to that maximum. An earlier equal maximum takes priority, and a qualifying late bid resets the clock to 30 seconds. Waiting until the final minutes cannot guarantee a win.

## 1. Establish which operations Nellis permits

Ask [Nellis support](https://nellisauction-help.freshdesk.com/support/home) for a written answer covering both data access and bid submission. A suggested request follows.

> I use a private, single-account auction planner. Does Nellis offer an authorized integration for reading selected lots, receiving closing-time changes, and submitting a native maximum bid after I explicitly approve that lot and amount? If so, could you provide the permitted scope, authentication and rate limits, test environment, duplicate-request handling, bid receipts, and access to bid history, outcomes and invoices?

| Response | Next step |
| --- | --- |
| No authorization or no response | Keep the manual planner. Develop and test only against synthetic auctions offline. |
| Read-only authorization | Use only the approved data for monitoring and reminders. Keep submission manual. |
| Explicit bidding authorization | Confirm the approved account, interface and restrictions. Verify how to resolve a lost response before enabling any real submission. |

Steps 2–8 describe a proposed implementation for an approved integration. No provider endpoint, credential format or sandbox is assumed to exist. All source paths below are relative to `biddingBot/project/`.

## 2. Separate real approvals from practice and reminders

- In `shared/types.ts` and `shared/planner.ts`, distinguish a manual plan, practice watch and authorized bid. Existing records must remain in their current modes after migration.
- In `src/Planner.tsx` and `src/App.tsx`, add a separate **Approve automatic bid** confirmation. Show the verified account, seller, auction, lot, pickup location, current price, deadline with time zone, fee breakdown, maximum bid, all-in cap and remaining pool.
- Record the exact approval and its version. A saved search, recommendation, pasted URL, budget reservation or reminder grants no authority to bid. A changed lot, pickup location, higher maximum or higher cap requires fresh approval.
- Keep the practice controls isolated. An expired approval or a paused account must never submit on restart.

## 3. Add a server-side connection

Create a proposed `server/auction-provider.ts` to handle the operations the provider documents. Verify account identity, read current lot details and server time, submit a native maximum, look up a submission, and retrieve open commitments, final results and invoices.

Keep provider credentials on the VPS, separate from the Bidwatch sign-in. Use only the approved authentication flow. If authorization expires, account identity changes, or data becomes stale, stop new submissions and show the reason. Continue checking outstanding obligations wherever access permits.

**Verify read access first.** Compare the approved feed with the listing and account history. Confirm lot identity, seller, pickup, price, minimum next bid, fee schedule, deadline and an actual extension before relying on the feed for scheduling.

## 4. Make one budget cover real obligations

Keep simulation funds separate. Extend `server/planner.ts` and `server/store.ts` so manual and automated commitments share one real-world ledger. When an existing plan is approved, transfer its reservation to the approval in one transaction. Counting it twice would understate the available balance.

```text
available = funds added − settled invoice totals − unresolved reservations
```

- Reserve the full cap in integer cents. Serialize competing approvals and reject any that exceed available funds. Include direct account bids and purchases once, matching them by provider identifiers. If they cannot be reconciled, suspend new automated commitments.
- Reuse `bidCeiling()` and `estimatedTotal()` only after verifying rates, taxable fees, rounding and increments. The practice calculator assumes a 15% premium and zero extra fees. [Nellis §§7.1–7.4](https://www.nellisauction.com/terms) describe location-based tax and premiums that can vary by event.
- Recalculate immediately before submission. If mandatory charges are unknown, the next valid bid is too high, or the approved maximum would now exceed the cap, skip and notify the owner.

With an illustrative **$100 cap**, 15% premium, 8.25% tax and no other fees, the planner estimates $99.59 at an $80 bid and $100.84 at $81. Reserve $100 and submit at most $80. If the invoice is $86.49, record that amount as spent and release $13.51.

## 5. Schedule one submission and preserve its receipt

Build a separate worker, proposed as `server/bid-worker.ts`. The current `Store.tick()` runs at startup, every second and from simulation actions. It can change the simulated winner locally. Keep those paths unable to send real bids.

1. Follow the provider’s current deadline. If it moves before submission, recalculate the window. If it moves after acceptance, keep monitoring the existing maximum.
2. At the window, recheck approval, pause state, account, lot status, eligibility, price, fees, available funds and existing bids. Skip when time or data quality is insufficient.
3. Atomically claim one attempt per account, auction, lot and approval version. Persist its unique request ID, amount, reservation and timestamp **before** sending. Block concurrent attempts for that lot.
4. Commit the local transaction. Send one maximum through the approved interface. Reuse a provider-supported duplicate-prevention key where available. Record the response in a second transaction.
5. Treat missing or ambiguous receipts as unresolved. A timeout could mean the bid was accepted. Never retry based on a timeout alone.

`Store.transaction()` and the HTTP `action()` wrapper in `server/app.ts` are synchronous. Keep network waits outside the transaction. The approval route should acknowledge the stored approval only. A provider receipt is separate evidence.

## 6. Resolve every attempt against the account

| Evidence | Required action |
| --- | --- |
| Disarmed before any attempt | Cancel the schedule and release the hold. |
| Confirmed rejection with no other commitment | Record the reason and release the hold. |
| Accepted maximum or temporary outbid status | Keep the full hold through extensions and pause. |
| Lost response, interrupted process or conflicting history | Freeze the hold. Check the receipt and account history. Require review if the evidence stays ambiguous. |
| Confirmed final loss | Release the hold exactly once. |
| Confirmed win | Keep the hold until the final cost is known. Record the invoice once and release the difference. If it exceeds the cap, record the actual cost, alert the owner and suspend new bids. |

Disable the planner’s manual **Lost** and **No bid** actions for unresolved automated attempts. Local countdowns, simulator results and reminder delivery cannot establish a final outcome. Pausing prevents new submissions. An accepted proxy can remain active under [Nellis §§1.4–1.7](https://www.nellisauction.com/terms).

## 7. Prove the behavior without spending money

Use a fake provider, controllable clock and isolated SQLite database. Run the existing backend, build and browser checks plus these cases.

- [ ] Two simultaneous $100 approvals against $150 produce one reservation.
- [ ] A manual plan converted to an approval keeps exactly one hold. A direct website bid consumes the remaining budget.
- [ ] A changed deadline reschedules an unsent bid. Repeated extensions after acceptance cause zero additional submissions.
- [ ] Missing fees, expired credentials, stale prices, duplicate clicks and a last-second pause cannot trigger an unauthorized bid.
- [ ] The provider accepts a bid but the response is lost. Restarting retrieves the original receipt, retains the hold and sends no duplicate.
- [ ] Repeated invoice notifications settle once. A missing invoice, unexpected overage or restored old backup blocks unsafe spending.

Next, use an approved sandbox if available. In a permitted read-only trial, log what the worker would have done with submission disabled. Compare decisions with actual closing times and costs. Passing simulator tests alone does not verify the integration.

## 8. Release and stop safely on the VPS

Keep the existing private hosting and backups. Add a persistent emergency stop, separate from the simulator pause. Require an explicit enablement decision and a fresh lot-specific approval before any real-money trial. No test purchase is authorized by this plan.

Update `deploy/check.mjs`, which currently requires simulation mode, to check the intended mode and reject accidental live activation. Keep a durable submission and settlement journal beyond the 500-event Activity history. After a deployment, rollback or database restore, reconcile open attempts against the provider before resuming.

Monitor clock drift, stale data, worker health, expiring credentials and unresolved bids. Configure and verify email separately. If a problem occurs, stop new submissions first, preserve reservations and receipts, then reconcile outstanding bids. Restarting the service cannot reverse a bid.
