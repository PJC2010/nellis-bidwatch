# Recorded verification

These checks ran successfully on **December 12, 2026**, from an independent export copy of the application. The application source/configuration files were compared with that verified copy before preparing the Git repository and matched exactly. Repository preparation adds documentation and ignore rules; it does not change bidding behavior.

Environment: Linux, Node.js v24.22.3, npm 11.19.1, Chromium at `/usr/bin/chromium`.

| Check | Result | Log |
| --- | --- | --- |
| Dependency installation | Passed (`npm ci`) | [install.txt](install.txt) |
| Backend tests | 16 passed, 0 failed | [backend-tests.txt](backend-tests.txt) |
| Build and TypeScript | Passed | [build.txt](build.txt) |
| End-to-end tests | 2 passed | [end-to-end-tests.txt](end-to-end-tests.txt) |

[results.json](results.json) records exact commands and UTC times. These are historical verification results, not a claim that a GitHub Actions workflow ran.

Coverage includes authentication, input validation, fee rounding, competing approvals, atomic budget reservations, pause behavior, proxy ties, extensions, settlement, restart persistence, uncertain exposure, saved-search deduplication, email status, and sample refresh. Browser checks cover saved preferences, alerts, typing focus during countdown updates, approvals, settlement, and mobile navigation.

No live Nellis bids, real SMTP deliveries, permanent-host deployment, or macOS/Windows execution were performed. Generated screenshots and the database snapshot remain in the separate ZIP export and are not needed to reproduce these checks from the source.
