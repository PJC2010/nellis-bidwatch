# Bidwatch continuation guide

Application code is at the repository root. Read `README.md`, `docs/handoff/README.md`, `docs/handoff/HANDOFF.md`, and `docs/handoff/CONTEXT_AND_DECISIONS.md` before continuing development.

- The user wants a private, always-on Nellis Auction app with individually approved lots, per-item all-in caps, a fixed shared pool replenished manually, email alerts, personal-use recommendations, and pickup locations chosen in the app.
- Current implementation is simulation-only. No live Nellis connector or SMTP provider is configured. Keep those limitations explicit.
- Preserve integer-cent calculations, atomic full-cap reservations, and submitted/uncertain exposure through pause and restart. A pause cannot cancel an accepted proxy maximum.
- Read `docs/handoff/LOCAL_SETUP.md` for Node 24+, cross-platform startup, and Chromium test setup. Historical verification is in `docs/handoff/verification/RESULTS.md`.
- Do not commit credentials, SQLite runtime state, `node_modules`, or generated output. The blank `.env.example` is intentionally tracked.
- Handoff records describe the earlier state; new user instructions and verified current code take precedence.
