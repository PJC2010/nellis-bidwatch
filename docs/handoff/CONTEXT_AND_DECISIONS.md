# Context and decisions

## User requests and confirmed preferences

The user initially asked: “I want to create a bot to use on a bidding website.” They identified **https://nellisauction.com/** and requested four abilities: monitor listings, alert the user, place bids within a set budget, and recommend bids. Their explicit priority was automatic bidding during “the last couple of minutes,” when other bidders are active.

The user then selected:

| Decision | User's explicit choice |
| --- | --- |
| Item selection | “I approve each item and its maximum budget, then bidding is automatic.” |
| Budget meaning | “Per-item limits plus a shared spending limit, including fees and taxes.” |
| Runtime/audience | “A private, always-on cloud app I can manage from my phone or computer.” |
| Pool replenishment | “Use a fixed spending pool that I replenish manually.” |
| Notification channel | “Email alerts.” |
| Recommendation purpose | “Personal-use bargains.” |
| Pickup locations | “Let me choose my pickup locations in the app.” |

The latest request is to export all work and context so another Codex agent can continue on the user's computer. That request does not change the desired eventual private cloud deployment.

No actual funding amount, approved item, email recipient, sales tax rate, pickup selection, Nellis credentials, SMTP credentials, or hosting provider has been supplied. Those values should be entered in app settings or an appropriate credential mechanism, not invented.

## Implementation choices made during development

These are defaults selected by the implementation, not additional explicit user requirements:

- App name: **Bidwatch**; personal, single-account workspace.
- A native maximum/proxy bid scheduled approximately **120 seconds** before the current closing time. The user requested final minutes; they did not separately choose the exact 120-second value or explicitly choose proxy over incremental bidding.
- React/TypeScript/Vite frontend, Express backend, SQLite persistence, Nodemailer email, Docker deployment template.
- Clearly labeled simulator because live access could not be verified. Simulation is a development fallback, **not the user's final objective**.
- Zero starting pool; no pickup locations, tax rate, watches, or saved searches preselected.
- 15% premium plus a configurable single simulated tax rate; conservative upward cent rounding, with the allowed bid maximum rounded down to whole dollars.
- Reserve the full approved total cap immediately. Block an approval if insufficient uncommitted pool remains.
- Suggested total ceiling: 55% of an illustrative comparison price for “Like new” items, 40% for other sample conditions, rounded down to whole dollars. This is an unvalidated sample heuristic, not market analysis or a user-approved valuation policy.
- Six sample listings, illustrative pickup names and Unsplash photos. Images may depict a category rather than the exact branded product.
- One backend process, a one-second worker interval, and frontend polling every five seconds. Live rate limits and timing requirements have not been established.

## Verified Nellis public documentation

These official help pages were successfully read during this session on December 12, 2026. Recheck current rules before implementing live purchases.

| Fact | Official source |
| --- | --- |
| A bid in the last 30 seconds extends the auction by another 30 seconds. | [Bid extensions](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007633-what-are-bid-extensions-) |
| A maximum bid lets the platform automatically place proxy bids up to that maximum. | [Maximum bids](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007629-what-is-a-max-bid-) |
| Proxy bids increase when challenged, rather than automatically charging the full maximum. | [Proxy bidding](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007630-what-is-a-proxy-bid-and-how-does-it-work-) |
| Equal bids favor the earlier bidder; another bidder must exceed the earlier maximum by at least $1. | [Equal bid priority](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007638-why-did-i-lose-an-item-even-though-my-bid-matched-the-highest-bid-) |
| A new bid must be at least $1 above the current price. | [Placing a bid](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007635-how-do-i-place-a-bid-) |
| The buyer premium is 15% of the winning bid, added before tax. | [Buyer premium](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007632-what-is-a-buyer-s-premium-) |
| Bids cannot be canceled online; customer service intervention is needed. | [Canceling bids](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007636-how-do-i-cancel-a-bid-) |
| Won items enter the Pick Ups cart; payment and pickup scheduling follow. | [End of an auction](https://nellisauction-help.freshdesk.com/support/solutions/articles/68000007631-what-happens-at-the-end-of-an-auction-) |

Implication: late bidding cannot guarantee that competitors will be unable to respond, and it gives up priority against an equal earlier maximum. The bot should follow the current closing time and extensions rather than rely on a fixed original deadline.

## Unverified terms and integration access

Direct requests to `https://nellisauction.com/`, `https://www.nellisauction.com/`, and `https://nellisauction.com/terms` returned **403 Forbidden** in the Cloud environment. A normal Cloud browser initialization also failed. No sign-in session, official API, submission endpoint, or supported integration was verified.

Brave Search indexed this excerpt of the official [Terms of Service](https://nellisauction.com/terms):

> “5.3 User Conduct: Use of automated bots, scripts, or other unauthorized tools to place bids. Any conduct that undermines the integrity, fairness, or competitiveness of the auction process.”

**This was an indexed excerpt, not the complete current terms.** The surrounding prohibition wording and any authorization exception were not read. It suggests a restriction requiring clarification; it does not establish that a particular integration is permitted or that every form of automation is prohibited. [Original targeted search](https://search.brave.com/search?q=site%3Anellisauction.com%2Fterms%20%22automated%22%20OR%20%22bots%22%20OR%20%22robot%22).

Useful research history: the working help center is `nellisauction-help.freshdesk.com`. The similarly named `nellisauction.freshdesk.com` returned 404. Brave yielded useful results but later rate-limited requests; further requests were stopped. Google/Bing/other searches did not resolve the integration. No challenge bypass or external support message was attempted.

## Work completed and communicated to the user

The source workspace started empty. The implementation was built under `/workspace/nellis-bidwatch` without a Git repository or remote. Parallel work covered the backend, frontend, independent financial review, and tests. All authored source is included here; separate agent memory is not needed to continue.

The user was given a private Cloud preview and was explicitly told the app is simulation-only, live Nellis monitoring/bidding remains unconnected, email requires SMTP setup, and permanent hosting is not configured. No real bids or email messages were sent during development or verification.

The old owner-authenticated preview was `https://53cfefbb5b3c8191addf6a506447616e--3000--preview.chatgpt.site/`. Its availability is not a dependency of this export, and it is not a permanent deployment.

## Repository continuation — December 13, 2026

The user subsequently requested pushing the project to a private GitHub repository. The source, tests, configuration templates, and handoff context are being versioned with application files at the repository root. The earlier export remains an independent archive; its database snapshot, generated screenshots, and checksum manifest are not required for a fresh clone. See the repository README and docs/handoff/README.md for current navigation.
