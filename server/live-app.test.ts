import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.js';
import type { Store } from './store.js';
import type { NellisConfig } from './nellis.js';
import { configFromEnv } from './nellis.js';

const liveConfig = (overrides: Partial<NellisConfig> = {}): NellisConfig => ({
  ...configFromEnv({ NELLIS_EMAIL: 'bot@example.test', NELLIS_PASSWORD: 'secret' } as NodeJS.ProcessEnv).config,
  siteBase: 'https://test.invalid',
  dryRun: true,
  ...overrides,
});

/** Minimal one-lot product page in the site's turbo-stream format. */
function productPageHtml(productId = '55001', closeMs = Date.now() + 90_000): string {
  const flat: unknown[] = [];
  const key = (name: string) => { const index = flat.length; flat.push(name); return index; };
  const val = (value: unknown) => { const index = flat.length; flat.push(value); return index; };
  const kId = { k: key('id'), v: val(productId) };
  const kPrice = { k: key('currentPrice'), v: val(5) };
  const kClose = { k: key('closeTime'), v: val(['D', closeMs]) };
  const kTitle = { k: key('title'), v: val('Live Test Lot') };
  const kStatus = { k: key('marketStatus'), v: val('open') };
  const kCount = { k: key('bidCount'), v: val(1) };
  const kName = key('name');
  const location = { [`_${kName}`]: val('North Las Vegas') };
  const kLocation = { k: key('location'), v: val(location) };
  const product = { [`_${kId.k}`]: kId.v, [`_${kPrice.k}`]: kPrice.v, [`_${kClose.k}`]: kClose.v, [`_${kTitle.k}`]: kTitle.v, [`_${kStatus.k}`]: kStatus.v, [`_${kCount.k}`]: kCount.v, [`_${kLocation.k}`]: kLocation.v };
  const productIndex = val(product);
  const kProduct = key('product');
  val({ [`_${kProduct}`]: productIndex });
  return `<script>window.__reactRouterContext.streamController.enqueue(${JSON.stringify(JSON.stringify(flat))});</script>`;
}

async function withApp<T>(options: Parameters<typeof createApp>[0], run: (base: string, headers: Record<string, string>, app: ReturnType<typeof createApp>) => Promise<T>): Promise<T> {
  const app = createApp({ dbPath: ':memory:', startWorker: false, ...options });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { 'content-type': 'application/json' };
  try {
    return await run(base, headers, app);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    app.locals.close();
  }
}

const post = (base: string, path: string, body: unknown, fetchImpl: typeof fetch = globalThis.fetch) => fetchImpl(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('live routes are inert in simulation mode and functional in live mode', async () => {
  const realFetch = globalThis.fetch;
  try {
    // Simulation mode: every live route answers 409 without touching the network.
    await withApp({ live: null }, async (base) => {
      const response = await post(base, '/api/live/search', { query: 'drill' }, realFetch);
      assert.equal(response.status, 409);
    });

    // Live mode with mocked site responses.
    const algoliaBody = JSON.stringify({ hits: [{ objectID: '55001', 'Lead Description': 'Live Test Lot', 'Item Condition': 'Used', 'Location Name': 'North Las Vegas', 'Time Remaining': (Date.now() + 90_000) / 1000, 'Photo': 'https://example.test/photo.jpg', 'Retail Price': 40 }] });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('algolia.net')) return new Response(algoliaBody, { status: 200 });
      if (url.includes('/p/')) return new Response(productPageHtml(), { status: 200 });
      throw new Error(`unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    await withApp({ live: { config: liveConfig() } }, async (base) => {
      const searchResponse = await post(base, '/api/live/search', { query: 'test' }, realFetch);
      assert.equal(searchResponse.status, 200);
      const search = await searchResponse.json();
      assert.equal(search.hits.length, 1);
      assert.equal(search.hits[0].productId, '55001');
      assert.ok(Math.abs(search.hits[0].closeTimeMs - (Date.now() + 90_000)) < 5_000);

      const addResponse = await post(base, '/api/live/add', { productId: '55001' }, realFetch);
      assert.equal(addResponse.status, 200);
      const added = await addResponse.json();
      const listing = added.listings.find((item: { id: string }) => item.id === 'live-55001');
      assert.ok(listing, 'the live lot is added to the workspace');
      assert.equal(listing.isDemo, false);
      assert.equal(listing.currentBidCents, 500);
      assert.equal(added.watches.some((watch: { listingId: string }) => watch.listingId === 'live-55001'), true);
      assert.equal(added.mode, 'live');
      assert.equal(added.live.configured, true);
      assert.equal(added.live.accountConnected, false);

      // Connecting without a reachable site reports the failure honestly.
      const connect = await post(base, '/api/live/connect', {}, realFetch);
      assert.equal(connect.status, 200);
      const connected = await connect.json();
      assert.equal(connected.live.accountConnected, false);
      assert.ok(connected.connection.message.length > 0);

      // The emergency stop persists and blocks submissions.
      const stop = await post(base, '/api/live/stop', { stopped: true }, realFetch);
      assert.equal((await stop.json()).live.stopped, true);
      const resume = await post(base, '/api/live/stop', { stopped: false }, realFetch);
      assert.equal((await resume.json()).live.stopped, false);
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the live worker claims one dry-run attempt inside the window and never duplicates it', async () => {
  const realFetch = globalThis.fetch;
  const closeMs = Date.now() + 300_000;
  let productFetches = 0;
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/p/')) { productFetches += 1; return new Response(productPageHtml('77001', closeMs), { status: 200 }); }
      throw new Error(`unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    await withApp({ live: { config: liveConfig() } }, async (base, _headers, app) => {
      const store = app.locals.store as Store;
      store.updateSettings({ pickupLocations: ['North Las Vegas'], taxRateBps: 825, bidWindowSeconds: 600 });
      store.replenish(50_000);
      const add = await post(base, '/api/live/add', { productId: '77001' }, realFetch);
      assert.equal(add.status, 200);
      store.arm('live-77001', 20_000);
      assert.equal(store.state().watches.find(w => w.listingId === 'live-77001')?.status, 'armed');

      await (app.locals.liveSync as () => Promise<void>)();
      let watch = store.state().watches.find(w => w.listingId === 'live-77001');
      assert.equal(watch?.status, 'submitted');
      assert.equal(watch?.attempt?.state, 'accepted');
      assert.match(watch?.attempt?.message ?? '', /Dry run/i);
      assert.ok(productFetches >= 1, 'the worker observed the live product page');

      // A second pass must not duplicate the attempt or resubmit.
      await (app.locals.liveSync as () => Promise<void>)();
      watch = store.state().watches.find(w => w.listingId === 'live-77001');
      assert.equal(watch?.status, 'submitted');
      assert.equal(store.state().pool.reservedCents, 20_000);
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('algolia close times survive as absolute timestamps', async () => {
  const realFetch = globalThis.fetch;
  void realFetch;
  const closeMs = Date.now() + 120_000;
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ hits: [{ objectID: '1', 'Lead Description': 'X', 'Time Remaining': Math.floor(closeMs / 1000) }] }), { status: 200 })) as unknown as typeof fetch;
    await withApp({ live: { config: liveConfig() } }, async (base) => {
      const response = await post(base, '/api/live/search', { query: 'x' }, realFetch);
      const body = await response.json();
      assert.ok(Math.abs(body.hits[0].closeTimeMs - closeMs) < 2_000);
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});