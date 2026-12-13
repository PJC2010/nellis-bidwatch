import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import nodemailer from 'nodemailer';
import { AppError } from './domain.js';
import { Store } from './store.js';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  password?: string;
  from: string;
}

export interface AppOptions {
  dbPath?: string;
  startWorker?: boolean;
  now?: () => number;
  smtp?: SmtpConfig | null;
  auth?: { username: string; password: string } | null;
  distPath?: string;
}

function equal(left: string, right: string) {
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  app.disable('x-powered-by');
  const store = new Store(options.dbPath ?? resolve('data/bidwatch.sqlite'), { now: options.now, smtpReady: !!options.smtp });
  app.locals.store = store;

  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'no-store' });
    next();
  });

  if (options.auth) {
    const { username, password } = options.auth;
    app.use((req, res, next) => {
      const header = req.headers.authorization ?? '';
      let candidate = '';
      if (header.startsWith('Basic ')) candidate = Buffer.from(header.slice(6), 'base64').toString('utf8');
      if (!equal(candidate, `${username}:${password}`)) {
        res.setHeader('WWW-Authenticate', 'Basic realm="Bidwatch", charset="UTF-8"');
        res.status(401).json({ error: 'Sign in to your private Bidwatch workspace.' });
        return;
      }
      next();
    });
  }

  const rates = new Map<string, { count: number; expires: number }>();
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const origin = req.headers.origin;
    if (origin) {
      let host = '';
      try { host = new URL(origin).host; } catch { /* Invalid origins are rejected. */ }
      if (host !== req.headers.host) return res.status(403).json({ error: 'Cross-origin changes are not allowed.' });
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: 'Cross-site changes are not allowed.' });
    if (req.method !== 'DELETE' && !req.is('application/json')) return res.status(415).json({ error: 'Use application/json for changes.' });
    const now = Date.now();
    const key = req.socket.remoteAddress ?? 'local';
    const entry = rates.get(key);
    if (!entry || entry.expires < now) rates.set(key, { count: 1, expires: now + 60_000 });
    else if (++entry.count > 120) return res.status(429).json({ error: 'Too many changes. Please wait a minute.' });
    if (rates.size > 1000) for (const [ip, value] of rates) if (value.expires < now) rates.delete(ip);
    return next();
  });
  app.use(express.json({ limit: '32kb' }));

  const action = (callback: (req: express.Request) => unknown): RequestHandler => (req, res, next) => {
    try { res.json(callback(req)); } catch (error) { next(error); }
  };
  const id = (req: express.Request) => String(req.params.listingId);
  app.get('/api/state', action(() => store.state()));
  app.post('/api/pool/replenish', action(req => store.replenish(req.body?.amountCents)));
  app.patch('/api/settings', action(req => store.updateSettings(req.body)));
  app.post('/api/watches', action(req => store.addWatch(req.body?.listingId)));
  app.delete('/api/watches/:listingId', action(req => store.removeWatch(id(req))));
  app.post('/api/watches/:listingId/arm', action(req => store.arm(id(req), req.body?.allInCapCents)));
  app.post('/api/watches/:listingId/disarm', action(req => store.disarm(id(req))));
  app.post('/api/searches', action(req => store.addSearch(req.body)));
  app.delete('/api/searches/:id', action(req => store.removeSearch(String(req.params.id))));
  app.post('/api/simulation/reset', action(() => store.resetSimulation()));
  app.post('/api/simulation/:listingId', action(req => store.simulate(id(req), req.body?.action)));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }));

  const dist = options.distPath ?? resolve('dist');
  app.use(express.static(dist, { index: false }));
  app.use((req, res, next) => {
    if (req.method === 'GET' && existsSync(resolve(dist, 'index.html'))) return res.sendFile(resolve(dist, 'index.html'));
    return next();
  });
  app.use((_req, res) => res.status(404).json({ error: 'Page not found. Build the frontend with npm run build.' }));
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof AppError) return res.status(error.status).json({ error: error.message });
    if (error?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON request.' });
    if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large.' });
    console.error('Bidwatch request failed. No request data or credentials were logged.');
    return res.status(500).json({ error: 'The change could not be completed. Your existing budget remains protected.' });
  };
  app.use(errors);

  let stopped = false;
  let mailBusy = false;
  const transporter = options.smtp ? nodemailer.createTransport({
    host: options.smtp.host, port: options.smtp.port, secure: options.smtp.secure,
    auth: options.smtp.user ? { user: options.smtp.user, pass: options.smtp.password } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  }) : null;
  const flushEmail = async () => {
    if (stopped || mailBusy || !transporter || !options.smtp) return;
    mailBusy = true;
    try {
      const job = store.claimEmail();
      if (!job) return;
      try {
        const result = await transporter.sendMail({ from: options.smtp.from, to: job.recipient, subject: job.subject, text: job.body });
        if (!stopped) store.finishEmail(job.id, Array.isArray(result.accepted) && result.accepted.length > 0);
      } catch { if (!stopped) store.finishEmail(job.id, false); }
    } catch {
      // A storage failure must not terminate the auction worker or blindly resend an uncertain message.
      console.error('Bidwatch could not update its email outbox. Delivery state was preserved for review.');
    } finally { mailBusy = false; }
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  if (options.startWorker !== false) {
    const run = () => {
      if (stopped) return;
      try { store.tick(); } catch { console.error('Bidwatch simulation worker paused this tick after an internal error. No live bids exist.'); }
      void flushEmail();
    };
    run(); timer = setInterval(run, 1000); timer.unref();
  }
  app.locals.close = () => { stopped = true; if (timer) clearInterval(timer); transporter?.close(); store.close(); };
  return app;
}
