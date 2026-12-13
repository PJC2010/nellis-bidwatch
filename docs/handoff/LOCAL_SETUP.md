# Set up on the receiving computer

## Requirements

- Node.js **24 or later** (the backend uses built-in `node:sqlite`).
- npm and network access to install the locked dependencies.
- A Chromium-family browser for end-to-end checks. The application itself can be viewed with a normal browser.
- Optional Docker for the eventual deployment template; optional SMTP credentials for email.

Open a terminal at the repository root. All commands below run there unless stated otherwise.

## Install and run

```sh
node --version
npm ci
npm run build
```

Copy `.env.example` to `.env` using a file manager, or use the appropriate shell command:

macOS/Linux:

```sh
cp .env.example .env
```

PowerShell:

```powershell
Copy-Item .env.example .env
```

Edit `.env` and set `APP_USERNAME` and `APP_PASSWORD` to newly chosen local credentials. Leave `TRUST_PROXY_AUTH=false`. SMTP can remain blank. Do not use the old Cloud preview's proxy-trust setting as a substitute for authentication on your computer.

Start with this cross-platform command:

```sh
node --env-file=.env --import tsx server/index.ts
```

Open `http://localhost:3000`. Port can be changed in `.env` if occupied. `DATA_PATH` defaults to `./data/bidwatch.sqlite` relative to the repository root.

The existing `npm start` script is `NODE_ENV=production tsx server/index.ts`: its inline environment assignment is POSIX-specific, and it does not load `.env`. The direct Node command above avoids both issues. Startup and static serving currently do not require `NODE_ENV` to be set.

## Checks

```sh
npm test
npm run build
```

These require no Nellis account or SMTP provider. The export verification ran 16 backend tests successfully; consult `docs/handoff/verification/RESULTS.md` for the actual fresh results.

For end-to-end tests, install an appropriate browser if needed:

```sh
npx playwright install chromium
node -e "console.log(require('@playwright/test').chromium.executablePath())"
```

Use the printed executable path as `CHROMIUM_PATH`. You may alternatively use an already installed compatible Chrome/Chromium executable.

macOS/Linux, replacing the placeholder with the actual executable path:

```sh
export CHROMIUM_PATH="/actual/path/to/chromium"
npm run test:e2e
```

PowerShell:

```powershell
$env:CHROMIUM_PATH = 'C:\actual\path\to\chrome.exe'
```

**Windows E2E adjustment:** In `playwright.config.ts`, change `webServer.command` from `npm start` to `node --import tsx server/index.ts`, then run `npm run test:e2e`. The test config already supplies its temporary server environment, so this command needs no `.env` file. This is a receiving-machine compatibility adjustment, not a change to bidding behavior. On Linux, the bundled default `/usr/bin/chromium` worked during export verification.

The test server uses port 3100, a temporary SQLite database, and empty SMTP settings. It does not reuse the main app's saved state. If Chromium fails to launch on the receiving OS, resolve the browser binary/dependencies first; do not interpret a launch failure as a passed browser test.

## Development workflow

Terminal 1:

```sh
node --env-file=.env --watch --import tsx server/index.ts
```

Terminal 2:

```sh
npm run dev
```

Vite serves on port 5173 and proxies `/api` to port 3000. If you change the backend port, update the Vite proxy accordingly. HTTP Basic authentication applies to backend requests. The simpler production build route on port 3000 is the recommended first local smoke test.

## State restoration

Fresh startup creates a new zero-budget sample workspace. No runtime database is tracked in Git. The separately delivered ZIP handoff contains the optional original snapshot and restoration instructions; its saved state had zero funding, zero commitments, and no configured user preferences.

## Later deployment

`docker compose up -d --build` uses `.env`, persists a named volume, and binds the container port to host loopback. Add an HTTPS reverse proxy/private access route for remote use. The Docker volume starts independently of any snapshot in the separately delivered ZIP.

Permanent hosting and email setup are still pending. A local development session is useful for continuing work, but does not provide the original always-on service if the machine sleeps or shuts down.
