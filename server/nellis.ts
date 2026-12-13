/**
 * Live Nellis Auction connector.
 *
 * Verified integration surface (December 13, 2026):
 * - Search/browse: the public Algolia index `nellisauction-prd` (objectID is the
 *   Nellis product id). Reachable without authentication from any egress IP.
 * - Item facts: server-rendered product pages at /p/<title>/<productId>. The
 *   React Router turbo-stream in the HTML carries currentPrice (whole dollars),
 *   closeTime, bidCount, retailPrice, buyerPremium, extensionInterval, location,
 *   marketStatus, and a bid history with isYourBid/isWinning flags.
 * - Login: a plain HTML form POST to /login (email, password, rememberMe).
 * - Bidding: POST /api/bids with JSON {productId, bid, recaptchaToken, origin}.
 *   The site runs reCAPTCHA Enterprise in WAF mode; authenticated writes carry an
 *   X-Recaptcha-Token header. The public site key is embedded in the frontend.
 * - Egress: nellisauction.com rejects some datacenter IPs with a bare 403.
 *   NELLIS_PROXY_URL routes all site traffic through an HTTP(S) proxy.
 *
 * Nothing here is simulated: every method performs a real HTTP request unless
 * `dryRun` is set, in which case decisions are logged without submitting.
 */
import { ProxyAgent, setGlobalDispatcher, type Dispatcher } from 'undici';
import { extractProduct, extractStreamPayload, parseStream, type NellisProduct } from './nellis-stream.js';

export const NELLIS_DEFAULTS = {
  siteBase: 'https://www.nellisauction.com',
  algoliaAppId: 'GL1QVP8R29',
  algoliaSearchKey: 'd22f83c614aa8eda28fa9eadda0d07b9',
  algoliaIndex: 'nellisauction-prd',
  recaptchaSiteKey: '6LfGGw8tAAAAAHEcgUx6Hcx7TyPpPzz_xT1G2vbB',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Bidwatch/1.0',
} as const;

export interface NellisConfig {
  siteBase: string;
  email: string | null;
  password: string | null;
  proxyUrl: string | null;
  algoliaAppId: string;
  algoliaSearchKey: string;
  algoliaIndex: string;
  recaptchaSiteKey: string | null;
  /** When true, bid submissions are logged but never sent. */
  dryRun: boolean;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): { config: NellisConfig; problems: string[] } {
  const problems: string[] = [];
  const email = env.NELLIS_EMAIL?.trim() || null;
  const password = env.NELLIS_PASSWORD || null;
  if (!!email !== !!password) problems.push('Set both NELLIS_EMAIL and NELLIS_PASSWORD, or neither.');
  const config: NellisConfig = {
    siteBase: (env.NELLIS_SITE_BASE?.trim() || NELLIS_DEFAULTS.siteBase).replace(/\/+$/, ''),
    email,
    password,
    proxyUrl: env.NELLIS_PROXY_URL?.trim() || null,
    algoliaAppId: env.NELLIS_ALGOLIA_ID?.trim() || NELLIS_DEFAULTS.algoliaAppId,
    algoliaSearchKey: env.NELLIS_ALGOLIA_KEY?.trim() || NELLIS_DEFAULTS.algoliaSearchKey,
    algoliaIndex: env.NELLIS_ALGOLIA_INDEX?.trim() || NELLIS_DEFAULTS.algoliaIndex,
    recaptchaSiteKey: env.NELLIS_RECAPTCHA_SITE_KEY?.trim() || NELLIS_DEFAULTS.recaptchaSiteKey,
    dryRun: env.NELLIS_DRY_RUN === 'true',
  };
  return { config, problems };
}

export interface HttpResult {
  status: number;
  body: string;
  headers: Headers;
}

/**
 * Minimal fetch wrapper with optional HTTP proxy, cookie jar, and timeouts.
 * Uses undici's ProxyAgent when a proxy URL is configured; otherwise plain fetch.
 */
export class NellisHttp {
  private dispatcher: Dispatcher | null = null;
  private cookies = new Map<string, string>();

  constructor(private config: Pick<NellisConfig, 'proxyUrl'>) {
    if (config.proxyUrl) {
      try {
        this.dispatcher = new ProxyAgent({ uri: config.proxyUrl });
      } catch {
        this.dispatcher = null;
      }
    }
  }

  setCookieHeader(setCookies: string[]) {
    for (const cookie of setCookies) {
      const [pair] = cookie.split(';');
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === '' || /expires=Thu, 01 Jan 1970/i.test(cookie) || /max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  cookieHeader(): string {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  serializeCookies(): string {
    return JSON.stringify([...this.cookies.entries()]);
  }

  restoreCookies(serialized: string) {
    this.cookies = new Map();
    try {
      const entries = JSON.parse(serialized) as [string, string][];
      if (Array.isArray(entries)) for (const [name, value] of entries) if (typeof name === 'string' && typeof value === 'string') this.cookies.set(name, value);
    } catch { /* A corrupt session simply starts logged out. */ }
  }

  async request(url: string, init: { method?: string; body?: string; contentType?: string; headers?: Record<string, string>; timeoutMs?: number; redirect?: RequestRedirect; direct?: boolean } = {}): Promise<HttpResult> {
    const headers: Record<string, string> = {
      'User-Agent': NELLIS_DEFAULTS.userAgent,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      ...(init.headers ?? {}),
    };
    if (init.contentType) headers['Content-Type'] = init.contentType;
    const cookie = this.cookieHeader();
    if (cookie) headers['Cookie'] = cookie;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 25_000);
    try {
      const response = await fetch(url, {
        method: init.method ?? 'GET',
        headers,
        body: init.body,
        redirect: init.redirect ?? 'follow',
        signal: controller.signal,
        // @ts-expect-error undici accepts a dispatcher on the standard fetch.
        dispatcher: init.direct || !this.dispatcher ? undefined : this.dispatcher,
      });
      const setCookies = typeof (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
        ? (response.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
        : [];
      if (setCookies.length) this.setCookieHeader(setCookies);
      const body = await response.text();
      return { status: response.status, body, headers: response.headers };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Keeps the global undici dispatcher untouched when no proxy is configured. */
export function configureGlobalProxy(proxyUrl: string | null): void {
  if (proxyUrl) setGlobalDispatcher(new ProxyAgent({ uri: proxyUrl }));
}

export interface AlgoliaHit {
  productId: string;
  title: string;
  condition: string;
  locationName: string;
  closeTimeMs: number;
  photoUrl: string | null;
  retailPriceCents: number | null;
}

export class NellisApiError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

export class NellisClient {
  constructor(readonly config: NellisConfig, readonly http: NellisHttp = new NellisHttp(config)) {}

  productUrl(productId: string | number): string {
    return `${this.config.siteBase}/p/${encodeURIComponent('item')}/${productId}`;
  }

  /** Searches the public Algolia index. Works from any egress IP. */
  async search(query: string, options: { hitsPerPage?: number; locationNames?: string[] } = {}): Promise<AlgoliaHit[]> {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const numericFilters = [`Time Remaining>${nowSeconds}`];
    if (options.locationNames?.length) {
      numericFilters.push(`Location Name:[${options.locationNames.map(name => `"${name.replace(/"/g, '\\"')}"`).join(',')}]`);
    }
    const body = JSON.stringify({
      query,
      hitsPerPage: Math.min(Math.max(options.hitsPerPage ?? 24, 1), 100),
      numericFilters,
      attributesToRetrieve: ['objectID', 'Lead Description', 'Item Condition', 'Location Name', 'Time Remaining', 'Photo', 'Retail Price'],
      attributesToHighlight: [],
    });
    const url = `https://${this.config.algoliaAppId.toLowerCase()}-dsn.algolia.net/1/indexes/${this.config.algoliaIndex}/query`;
    let result: { status: number; body: string };
    try {
      // The Algolia endpoint is reachable directly even when the www host needs a proxy.
      result = await this.http.request(url, {
        method: 'POST', contentType: 'application/json', body, timeoutMs: 15_000, direct: true,
        headers: { 'X-Algolia-API-Key': this.config.algoliaSearchKey, 'X-Algolia-Application-Id': this.config.algoliaAppId },
      });
    } catch (error) {
      throw new NellisApiError(`Nellis search is unreachable: ${(error as Error).message}`, 0);
    }
    if (result.status !== 200) throw new NellisApiError(`Nellis search returned HTTP ${result.status}.`, result.status);
    let parsed: { hits?: Record<string, unknown>[] };
    try { parsed = JSON.parse(result.body) as { hits?: Record<string, unknown>[] }; } catch { throw new NellisApiError('Nellis search returned an unreadable response.', result.status); }
    return (parsed.hits ?? []).map(hit => ({
      productId: String(hit.objectID ?? ''),
      title: String(hit['Lead Description'] ?? ''),
      condition: String(hit['Item Condition'] ?? 'Unknown'),
      locationName: String(hit['Location Name'] ?? ''),
      closeTimeMs: Math.round(Number(hit['Time Remaining']) * 1000),
      photoUrl: typeof hit['Photo'] === 'string' ? hit['Photo'] : null,
      retailPriceCents: typeof hit['Retail Price'] === 'number' ? Math.round(hit['Retail Price'] * 100) : null,
    })).filter(hit => hit.productId && hit.title);
  }

  /** Fetches and parses one live product page. Throws when the page is blocked or unreadable. */
  async fetchProduct(productId: string | number): Promise<NellisProduct> {
    const result = await this.http.request(this.productUrl(productId), { timeoutMs: 25_000 });
    if (result.status === 403) throw new NellisApiError('nellisauction.com returned 403 for this server’s IP. Set NELLIS_PROXY_URL to a proxy on an accepted network.', 403);
    if (result.status !== 200) throw new NellisApiError(`Product page returned HTTP ${result.status}.`, result.status);
    const stream = extractStreamPayload(result.body);
    if (!stream) throw new NellisApiError('Product page did not contain a readable auction payload.', result.status);
    const decoded = parseStream(stream);
    const product = extractProduct(decoded);
    if (!product) throw new NellisApiError('Product page payload did not contain an auction. The item may have been removed.', result.status);
    return product;
  }
}

export interface LoginOutcome {
  ok: boolean;
  message: string;
}

/**
 * An authenticated Nellis account session. Cookies persist across restarts through
 * serializeCookies/restoreCookies so a restart does not force a fresh login.
 */
export class NellisAccount {
  constructor(private client: NellisClient) {}

  get http(): NellisHttp { return this.client.http; }

  serializeCookies(): string { return this.client.http.serializeCookies(); }
  restoreCookies(serialized: string) { this.client.http.restoreCookies(serialized); }

  async login(recaptchaToken: string | null = null): Promise<LoginOutcome> {
    const { email, password } = this.client.config;
    if (!email || !password) return { ok: false, message: 'Nellis credentials are not configured on the server (NELLIS_EMAIL / NELLIS_PASSWORD).' };
    const headers: Record<string, string> = {};
    if (recaptchaToken) headers['X-Recaptcha-Token'] = recaptchaToken;
    const body = new URLSearchParams({ email, password, rememberMe: 'on' }).toString();
    let result;
    try {
      result = await this.client.http.request(`${this.client.config.siteBase}/login`, { method: 'POST', contentType: 'application/x-www-form-urlencoded', body, headers, redirect: 'manual', timeoutMs: 25_000 });
    } catch (error) {
      return { ok: false, message: `Login request failed: ${(error as Error).message}` };
    }
    if (result.status === 403) return { ok: false, message: 'Login was blocked with HTTP 403. The site is rejecting this server’s network; configure NELLIS_PROXY_URL if needed.' };
    if (/invalid email or password/i.test(result.body)) return { ok: false, message: 'Nellis rejected the email or password.' };
    if (result.status === 302 || result.status === 303 || result.status === 307 || result.status === 308) {
      const location = result.headers.get('location') ?? '';
      if (/\/login/.test(location) && !/dashboard|spotlight/.test(location)) return { ok: false, message: 'Nellis redirected back to the login page; credentials were not accepted.' };
      return { ok: true, message: `Signed in to Nellis as ${email}.` };
    }
    if (result.status === 200 && /dashboard|my-account|sign out/i.test(result.body)) return { ok: true, message: `Signed in to Nellis as ${email}.` };
    if (result.status >= 200 && result.status < 300) return { ok: true, message: `Signed in to Nellis as ${email}.` };
    return { ok: false, message: `Login returned HTTP ${result.status}.` };
  }

  /**
   * Submits one native maximum bid. The attempt journal in the store decides whether
   * this runs; the connector only performs the request and classifies the reply.
   *
   * - 2xx without an error marker: accepted.
   * - 4xx: rejected with the site's message.
   * - 5xx, timeout, or an unreadable body: ambiguous (the bid may have landed).
   */
  async placeBid(productId: string, bidDollars: number, recaptchaToken: string | null): Promise<{ outcome: 'accepted' | 'rejected' | 'ambiguous'; message: string }> {
    const headers: Record<string, string> = { 'Accept': 'application/json' };
    if (recaptchaToken) headers['X-Recaptcha-Token'] = recaptchaToken;
    const body = JSON.stringify({ productId: Number(productId), bid: bidDollars, recaptchaToken, origin: 'product-detail' });
    let result;
    try {
      result = await this.client.http.request(`${this.client.config.siteBase}/api/bids`, { method: 'POST', contentType: 'application/json', body, headers, timeoutMs: 25_000 });
    } catch (error) {
      return { outcome: 'ambiguous', message: `No reply from Nellis for the bid (${(error as Error).message}). The bid may have been accepted; it will be reconciled against the auction before any retry.` };
    }
    const snippet = result.body.slice(0, 400);
    if (result.status === 403) return { outcome: 'ambiguous', message: 'Nellis returned 403 for the bid submission. The network path may be blocked; the bid state is unresolved until reconciled.' };
    if (result.status >= 200 && result.status < 300) {
      if (/"error"\s*:\s*\{[^}]*"status"/.test(snippet) || /"code":"(?!ok)/.test(snippet) && !/"data"/.test(snippet)) {
        return { outcome: 'rejected', message: `Nellis answered with an error: ${snippet.replace(/\s+/g, ' ').slice(0, 200)}` };
      }
      return { outcome: 'accepted', message: 'Nellis accepted the bid submission.' };
    }
    if (result.status >= 400 && result.status < 500) {
      const text = result.body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
      return { outcome: 'rejected', message: `Nellis rejected the bid (HTTP ${result.status}). ${text}` };
    }
    return { outcome: 'ambiguous', message: `Nellis returned HTTP ${result.status} for the bid. The bid may have been accepted; it will be reconciled before any retry.` };
  }
}

/**
 * Generates reCAPTCHA Enterprise tokens with a headless Chromium page when one is
 * available. Nellis runs reCAPTCHA in WAF mode; without a token some deployments
 * reject writes. When Chromium is unavailable the caller proceeds with null and the
 * site's actual response decides the attempt outcome.
 */
export class RecaptchaTokenFactory {
  private browser: { close: () => Promise<void> } | null = null;
  private pagePromise: Promise<{ page: import('playwright-core').Page; siteKey: string } | null> | null = null;
  private cache: { token: string; expiresAt: number } | null = null;
  private failures = 0;

  constructor(private config: Pick<NellisConfig, 'recaptchaSiteKey' | 'proxyUrl'>) {}

  get available(): boolean { return this.failures < 3; }

  private async launch(): Promise<{ page: import('playwright-core').Page; siteKey: string } | null> {
    const siteKey = this.config.recaptchaSiteKey;
    if (!siteKey) return null;
    try {
      const { chromium } = await import('playwright-core');
      const proxy = this.config.proxyUrl ? { server: this.config.proxyUrl } : undefined;
      const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
      const browser = await chromium.launch({ headless: true, proxy, executablePath, args: ['--no-sandbox'] });
      this.browser = browser;
      const context = await browser.newContext({ userAgent: NELLIS_DEFAULTS.userAgent });
      const page = await context.newPage();
      await page.route('https://www.nellisauction.com/**', route => {
        const url = route.request().url();
        if (url.includes('/recaptcha/')) return route.continue();
        return route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html><head><script src="https://www.google.com/recaptcha/enterprise.js?render=${siteKey}"></script></head><body>bidwatch</body></html>` });
      });
      await page.goto('https://www.nellisauction.com/', { timeout: 30_000 });
      return { page, siteKey };
    } catch (error) {
      this.failures += 1;
      if (process.env.NELLIS_DEBUG_RECAPTCHA) console.error(`Bidwatch reCAPTCHA browser unavailable: ${(error as Error).message}`);
      await this.close().catch(() => undefined);
      return null;
    }
  }

  async token(action = 'place_bid'): Promise<string | null> {
    if (!this.available || !this.config.recaptchaSiteKey) return null;
    if (this.cache && this.cache.expiresAt > Date.now() + 30_000) return this.cache.token;
    if (!this.pagePromise) this.pagePromise = this.launch();
    const session = await this.pagePromise;
    if (!session) return null;
    try {
      // A string body avoids bundler-injected helpers (e.g. tsx's __name) that do not
      // exist inside the browser context.
      const script = `new Promise((resolve, reject) => {
        const siteKey = ${JSON.stringify(session.siteKey)};
        const actionName = ${JSON.stringify(action)};
        const deadline = Date.now() + 20000;
        const poll = () => {
          const enterprise = window.grecaptcha && window.grecaptcha.enterprise;
          if (enterprise) { enterprise.execute(siteKey, { action: actionName }).then(resolve).catch(reject); return; }
          if (Date.now() > deadline) { reject(new Error('reCAPTCHA SDK did not load')); return; }
          setTimeout(poll, 250);
        };
        poll();
      })`;
      const token = await session.page.evaluate(script) as string;
      this.cache = { token, expiresAt: Date.now() + 100_000 };
      return token;
    } catch {
      // A failed token is not fatal; the site decides whether the write needs one.
      this.pagePromise = this.launch();
      return null;
    }
  }

  async close() {
    const browser = this.browser;
    this.browser = null;
    this.pagePromise = null;
    if (browser) await browser.close();
  }
}