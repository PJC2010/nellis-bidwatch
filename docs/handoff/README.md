# Continue Bidwatch development

The project is a tested simulation prototype plus a **live Nellis connector on the `feature/live-nellis-bot` branch**. The live read path (Algolia search, product-page monitoring, extensions, reconciliation data) and the bid-submission endpoint are verified against the real site; what remains is a real-account trial (login, one accepted bid, invoice reconciliation), SMTP configuration, and permanent hosting. See [Live integration notes](LIVE_INTEGRATION.md).

After cloning this repository, open its root folder in Codex and paste [NEXT_AGENT_PROMPT.md](NEXT_AGENT_PROMPT.md).

Read these in order:

1. [Project README](../../README.md): install, run, and try the simulator.
2. [Context and decisions](CONTEXT_AND_DECISIONS.md): the user's settled preferences, implementation defaults, and verified Nellis sources.
3. [Engineering handoff](HANDOFF.md): architecture, financial invariants, limitations, and next milestones.
4. [Live integration notes](LIVE_INTEGRATION.md): the verified nellisauction.com surface, payload formats, egress blocking, and what still needs the owner's account.
5. [Local setup](LOCAL_SETUP.md): Node 24+, Windows/macOS/Linux considerations, and browser tests.
6. [Verification results](verification/RESULTS.md): the successful independent export checks and logs.
7. [API contract](../../CONTRACT.md) and [shared types](../../shared/types.ts): the implemented interfaces.

Application files are at the repository root, not in a nested `project/` directory. A new clone generates its own sample database on startup. The earlier standalone ZIP remains the archival handoff containing screenshots and the optional pristine database snapshot; it is not required to work from this repository.

The next important step is a real-account live trial: configure `NELLIS_EMAIL`/`NELLIS_PASSWORD` (and `NELLIS_PROXY_URL` if the host's egress is blocked), connect in Settings, and verify one approved lot through login → submission → receipt → settlement. Do not equate passing simulator tests with live-site compatibility.
