import { resolve } from 'node:path';
import { createApp, type SmtpConfig } from './app.js';
import { configFromEnv } from './nellis.js';

const username = process.env.APP_USERNAME;
const password = process.env.APP_PASSWORD;
if ((!username || !password) && process.env.TRUST_PROXY_AUTH !== 'true') {
  console.error('Set APP_USERNAME and APP_PASSWORD for private access, or explicitly set TRUST_PROXY_AUTH=true behind an authenticated private proxy.');
  process.exit(1);
}
if ((username && !password) || (!username && password)) {
  console.error('Set both APP_USERNAME and APP_PASSWORD, or neither when using an authenticated private proxy.');
  process.exit(1);
}

let smtp: SmtpConfig | null = null;
if (process.env.SMTP_HOST && process.env.SMTP_FROM) {
  const port = Number(process.env.SMTP_PORT ?? 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SMTP_PORT must be a valid port number.');
  if (!!process.env.SMTP_USER !== !!process.env.SMTP_PASSWORD) throw new Error('Set both SMTP_USER and SMTP_PASSWORD, or neither.');
  smtp = { host: process.env.SMTP_HOST, from: process.env.SMTP_FROM, port, secure: process.env.SMTP_SECURE === 'true', user: process.env.SMTP_USER, password: process.env.SMTP_PASSWORD };
}
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid port number.');

// Live mode is opt-in: NELLIS_MODE=live. Simulation remains the default.
let live: { config: ReturnType<typeof configFromEnv>['config'] } | null = null;
if (process.env.NELLIS_MODE === 'live') {
  const { config, problems } = configFromEnv(process.env);
  for (const problem of problems) console.error(`Bidwatch live configuration: ${problem}`);
  if (problems.length) {
    console.error('Live mode is enabled but its configuration is incomplete; continuing in simulation mode.');
  } else {
    live = { config };
    console.log(`Bidwatch live mode is enabled.${config.dryRun ? ' Dry run: decisions are logged without submitting bids.' : ''}${config.proxyUrl ? ` Site traffic routes through ${config.proxyUrl}.` : ''}`);
  }
}

const app = createApp({ dbPath: process.env.DATA_PATH ?? resolve('data/bidwatch.sqlite'), smtp, auth: username && password ? { username, password } : null, live });
const server = app.listen(port, '0.0.0.0', () => console.log(live ? `Bidwatch is running on port ${port} in live mode against nellisauction.com.` : `Bidwatch is running on port ${port} in simulation mode. Live Nellis bidding is unavailable.`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  server.close(() => { app.locals.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
});
