# Continue Bidwatch development

The project is a tested simulation prototype. Its primary unfinished feature is automatic, budget-limited bidding on **real** Nellis auctions. Live monitoring/bidding, SMTP configuration, and permanent hosting remain to be completed.

After cloning this repository, open its root folder in Codex and paste [NEXT_AGENT_PROMPT.md](NEXT_AGENT_PROMPT.md).

Read these in order:

1. [Project README](../../README.md): install, run, and try the simulator.
2. [Context and decisions](CONTEXT_AND_DECISIONS.md): the user's settled preferences, implementation defaults, and verified Nellis sources.
3. [Engineering handoff](HANDOFF.md): architecture, financial invariants, limitations, and next milestones.
4. [Local setup](LOCAL_SETUP.md): Node 24+, Windows/macOS/Linux considerations, and browser tests.
5. [Verification results](verification/RESULTS.md): the successful independent export checks and logs.
6. [API contract](../../CONTRACT.md) and [shared types](../../shared/types.ts): the implemented interfaces.

Application files are at the repository root, not in a nested `project/` directory. A new clone generates its own sample database on startup. The earlier standalone ZIP remains the archival handoff containing screenshots and the optional pristine database snapshot; it is not required to work from this repository.

The next important step is verifying an accessible, supported Nellis integration and its current terms, then implementing live authentication, listing data, bid receipts, and outcome reconciliation. Do not equate passing simulator tests with live-site compatibility.
