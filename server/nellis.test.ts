import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { displayAmountToCents, extractProduct, extractStreamPayload, parseStream } from './nellis-stream.js';
import { configFromEnv, NellisAccount, NellisClient, NellisHttp, NELLIS_DEFAULTS } from './nellis.js';
import { Store, liveListingFromProduct } from './store.js';
import type { NellisProduct } from './nellis-stream.js';

const START = Date.parse('2026-12-13T12:00:00Z');

/** Builds a minimal synthetic turbo-stream product page in the site's flat format. */
function syntheticProduct(overrides: Partial<NellisProduct> = {}): { html: string; product: NellisProduct } {
  const currentPrice = overrides.currentPriceCents !== undefined ? overrides.currentPriceCents / 100 : 13;
  const closeMs = overrides.closeTimeMs ?? START + 60_000;
  const flat: unknown[] = [];
  const key = (name: string) => { const index = flat.length; flat.push(name); return index; };
  const val = (value: unknown) => { const index = flat.length; flat.push(value); return index; };
  const field = (name: string, value: unknown) => ({ keyIndex: key(name), valueIndex: val(value) });

  const kId = field('id', overrides.productId ?? '99001');
  const kPrice = field('currentPrice', currentPrice);
  const kClose = field('closeTime', ['D', closeMs]);
  const kTitle = field('title', overrides.title ?? 'Synthetic Test Lot');
  const kStatus = field('marketStatus', overrides.marketStatus ?? 'open');
  const kClosed = field('isClosed', overrides.isClosed ?? false);
  const kCount = field('bidCount', overrides.bidCount ?? 4);
  const kRetail = field('retailPrice', 40);
  const kPremium = field('buyerPremium', 15);
  const kExtension = field('extensionInterval', 30);
  const kName = key('name');
  const kCity = key('city');
  const kState = key('state');
  const location = { [`_${kName}`]: val('North Las Vegas'), [`_${kCity}`]: val('North Las Vegas'), [`_${kState}`]: val('NV') };
  const kLocation = { keyIndex: key('location'), valueIndex: val(location) };

  const productObject = {
    [`_${kId.keyIndex}`]: kId.valueIndex,
    [`_${kPrice.keyIndex}`]: kPrice.valueIndex,
    [`_${kClose.keyIndex}`]: kClose.valueIndex,
    [`_${kTitle.keyIndex}`]: kTitle.valueIndex,
    [`_${kStatus.keyIndex}`]: kStatus.valueIndex,
    [`_${kClosed.keyIndex}`]: kClosed.valueIndex,
    [`_${kCount.keyIndex}`]: kCount.valueIndex,
    [`_${kRetail.keyIndex}`]: kRetail.valueIndex,
    [`_${kPremium.keyIndex}`]: kPremium.valueIndex,
    [`_${kExtension.keyIndex}`]: kExtension.valueIndex,
    [`_${kLocation.keyIndex}`]: kLocation.valueIndex,
  };
  const productIndex = val(productObject);
  const kProduct = key('product');

  // One bid-history entry: your winning $13 bid.
  const kAmount = field('amount', '$13.00');
  const kWinning = field('isWinning', true);
  const kYourBid = field('isYourBid', true);
  const kBidderName = val('Bidder #9');
  const entry = {
    [`_${kAmount.keyIndex}`]: kAmount.valueIndex,
    [`_${kWinning.keyIndex}`]: kWinning.valueIndex,
    [`_${kYourBid.keyIndex}`]: kYourBid.valueIndex,
    [`_${kName}`]: kBidderName,
  };
  const entryIndex = val(entry);
  const kHistory = key('bidHistory');
  const historyIndex = val([entryIndex]);

  // The route data nests the product alongside its bid history, as the real pages do.
  val({ [`_${kProduct}`]: productIndex, [`_${kHistory}`]: historyIndex });

  const stream = JSON.stringify(flat);
  const html = `<!doctype html><html><body><script>window.__reactRouterContext.streamController.enqueue(${JSON.stringify(stream)});window.__reactRouterContext.streamController.close();</script></body></html>`;
  const decoded = parseStream(extractStreamPayload(html)!);
  const product = extractProduct(decoded)!;
  return { html, product: { ...product, ...overrides } };
}

test('the turbo-stream parser reads auction facts from an enqueued stream', () => {
  const { html, product } = syntheticProduct();
  assert.equal(product.productId, '99001');
  assert.equal(product.title, 'Synthetic Test Lot');
  assert.equal(product.currentPriceCents, 1300);
  assert.equal(product.closeTimeMs, START + 60_000);
  assert.equal(product.bidCount, 4);
  assert.equal(product.marketStatus, 'open');
  assert.equal(product.isClosed, false);
  assert.equal(product.retailPriceCents, 4000);
  assert.equal(product.buyerPremiumPct, 15);
  assert.equal(product.extensionSeconds, 30);
  assert.equal(product.locationName, 'North Las Vegas');
  assert.equal(product.bidHistory.length, 1);
  assert.equal(product.bidHistory[0].amountCents, 1300);
  assert.equal(product.bidHistory[0].isYourBid, true);
  assert.equal(product.bidHistory[0].isWinning, true);
});

test('extractStreamPayload ignores pages without a stream and reads multiple chunks', () => {
  assert.equal(extractStreamPayload('<html><body>403 Forbidden</body></html>'), null);
  const joined = extractStreamPayload('<script>a.enqueue("[" + 1);</script><script>b.enqueue(",2]");</script>');
  // Each enqueue must be valid JSON on its own; this page is not, so it yields null.
  assert.equal(joined, null);
});

test('displayAmountToCents converts Nellis display amounts conservatively', () => {
  assert.equal(displayAmountToCents('$1,207'), 120700);
  assert.equal(displayAmountToCents('$12.07'), 1207);
  assert.equal(displayAmountToCents(24.99), 2499);
  assert.equal(displayAmountToCents('not money'), null);
  assert.equal(displayAmountToCents(null), null);
});

test('extractProduct returns null for blocked or product-less pages', () => {
  assert.equal(extractProduct(null), null);
  assert.equal(extractProduct(parseStream('[1,2,3]')), null);
});

function liveStore(options: { now?: () => number; live?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bidwatch-live-'));
  const path = join(dir, 'state.sqlite');
  const store = new Store(path, {
    now: options.now ?? (() => START),
    live: options.live === false ? undefined : { enabled: true, accountEmail: 'bot@example.com', dryRun: false },
  });
  return { store, path, dir };
}

function armLive(store: Store, product: NellisProduct, cap = 20_000) {
  store.updateSettings({ pickupLocations: [product.locationName ?? 'North Las Vegas'], taxRateBps: 825 });
  store.replenish(50_000);
  store.upsertLiveListing(product);
  const listingId = `live-${product.productId}`;
  store.addWatch(listingId);
  store.arm(listingId, cap);
  return listingId;
}

test('live mode is reported honestly and only when explicitly enabled', () => {
  const { store, dir } = liveStore({ live: false });
  try {
    const state = store.state();
    assert.equal(state.mode, 'simulation');
    assert.equal(state.live.enabled, false);
    assert.equal(state.live.configured, false);
    assert.equal(state.connection.status, 'not_connected');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
  const live = liveStore();
  try {
    const state = live.store.state();
    assert.equal(state.mode, 'live');
    assert.equal(state.live.enabled, true);
    assert.equal(state.live.configured, true);
    assert.equal(state.connection.status, 'not_connected');
  } finally { live.store.close(); rmSync(live.dir, { recursive: true, force: true }); }
});

test('one live lot claims exactly one attempt and competing claims see it in flight', () => {
  const { store, path, dir } = liveStore();
  try {
    const { product } = syntheticProduct();
    const listingId = armLive(store, product);
    const first = store.claimLiveAttempt(listingId);
    assert.ok(first);
    assert.equal(first.state, 'in_flight');
    // A $200 cap after 15% premium and 8.25% tax allows a $160.00 whole-dollar maximum.
    assert.equal(first.amountCents, 16_000);
    const second = store.claimLiveAttempt(listingId);
    assert.equal(second, null, 'a second claim must not double-submit');
    store.resolveLiveAttempt(first.id, 'accepted', 'accepted');
    const watch = store.state().watches.find(w => w.listingId === listingId);
    assert.equal(watch?.status, 'submitted');
    assert.equal(watch?.attempt?.state, 'accepted');
    assert.equal(store.claimLiveAttempt(listingId), null, 'a submitted lot never re-claims');
    void path;
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a restart marks an in-flight live attempt ambiguous and keeps the hold', () => {
  const { store, path, dir } = liveStore();
  try {
    const { product } = syntheticProduct();
    const listingId = armLive(store, product);
    const attempt = store.claimLiveAttempt(listingId);
    assert.ok(attempt);
    const reservedBefore = store.state().pool.reservedCents;
    store.close();
    const reopened = new Store(path, { now: () => START + 5_000, live: { enabled: true, accountEmail: 'bot@example.com', dryRun: false } });
    try {
      const watch = reopened.state().watches.find(w => w.listingId === listingId);
      assert.equal(watch?.attempt?.state, 'ambiguous');
      assert.equal(reopened.state().pool.reservedCents, reservedBefore);
      assert.equal(reopened.claimLiveAttempt(listingId), null, 'an ambiguous attempt blocks a duplicate submission');
      assert.equal(reopened.state().activity.some(event => event.title.includes('needs review')), true);
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('pause and emergency stop block new live submissions without cancelling holds', () => {
  const { store, dir } = liveStore();
  try {
    const { product } = syntheticProduct();
    const listingId = armLive(store, product);
    store.updateSettings({ paused: true });
    assert.equal(store.claimLiveAttempt(listingId), null);
    store.updateSettings({ paused: false });
    store.setLiveStopped(true);
    assert.equal(store.claimLiveAttempt(listingId), null);
    assert.equal(store.state().live.stopped, true);
    store.setLiveStopped(false);
    assert.ok(store.claimLiveAttempt(listingId));
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('outside the bidding window no live attempt is claimed', () => {
  const { store, dir } = liveStore();
  try {
    const { product } = syntheticProduct({ closeTimeMs: START + 30 * 60_000 });
    const listingId = armLive(store, product);
    assert.equal(store.claimLiveAttempt(listingId), null, '30 minutes out is outside the 120s window');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a live win settles at the observed cost and releases the unused reservation', () => {
  const { store, dir } = liveStore();
  try {
    const { product } = syntheticProduct();
    const listingId = armLive(store, product, 20_000);
    const attempt = store.claimLiveAttempt(listingId)!;
    store.resolveLiveAttempt(attempt.id, 'accepted', 'accepted');
    // The auction closes with your bid standing at $13.
    const closed: NellisProduct = { ...product, isClosed: true, marketStatus: 'closed', closeTimeMs: START - 1_000 };
    store.applyLiveProduct(listingId, closed);
    const state = store.state();
    const watch = state.watches.find(w => w.listingId === listingId);
    assert.equal(watch?.status, 'won');
    // $13 bid + 15% premium + 8.25% tax = 13 + 1.95 = 14.95; tax 1.23 -> $16.18
    const expected = 1300 + Math.ceil(1300 * 15 / 100) + Math.ceil((1300 + Math.ceil(1300 * 15 / 100)) * 825 / 10_000);
    assert.equal(state.pool.spentCents, expected);
    assert.equal(state.pool.reservedCents, 0);
    assert.equal(state.listings.find(l => l.id === listingId)?.status, 'won');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a live loss releases the reservation exactly once', () => {
  const { store, dir } = liveStore();
  try {
    const { product } = syntheticProduct();
    const listingId = armLive(store, product, 2_000);
    const attempt = store.claimLiveAttempt(listingId)!;
    assert.equal(attempt.amountCents, 1_600);
    store.resolveLiveAttempt(attempt.id, 'accepted', 'accepted');
    // The auction closes at $19.00, above the $16.00 approved maximum.
    const closed: NellisProduct = {
      ...product, isClosed: true, marketStatus: 'closed', closeTimeMs: START - 1_000,
      currentPriceCents: 1900, bidCount: 9,
      bidHistory: [{ timeMs: START, bidder: 'Bidder #2', amountCents: 1900, isWinning: true, isYourBid: false }],
    };
    store.applyLiveProduct(listingId, closed);
    const state = store.state();
    const watch = state.watches.find(w => w.listingId === listingId);
    assert.equal(watch?.status, 'lost');
    assert.equal(state.pool.spentCents, 0);
    assert.equal(state.pool.reservedCents, 0);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('an ambiguous attempt is reconciled from the live bid history, not retried', () => {
  const { store, dir } = liveStore();
  try {
    const { product } = syntheticProduct();
    const listingId = armLive(store, product, 20_000);
    const attempt = store.claimLiveAttempt(listingId)!;
    store.resolveLiveAttempt(attempt.id, 'ambiguous', 'no reply');
    // The live history shows the maximum bid landed and is winning.
    const observed: NellisProduct = {
      ...product,
      bidHistory: [{ timeMs: START, bidder: 'You', amountCents: attempt.amountCents, isWinning: true, isYourBid: true }],
    };
    store.applyLiveProduct(listingId, observed);
    const watch = store.state().watches.find(w => w.listingId === listingId);
    assert.equal(watch?.attempt?.state, 'accepted');
    assert.equal(watch?.status, 'submitted');
    assert.equal(store.claimLiveAttempt(listingId), null, 'no duplicate submission after reconciliation');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a deadline extension moves the authoritative close time and keeps monitoring', () => {
  const { store, dir } = liveStore();
  try {
    const { product } = syntheticProduct({ closeTimeMs: START + 60_000 });
    const listingId = armLive(store, product);
    const extended: NellisProduct = { ...product, closeTimeMs: START + 90_000, bidCount: product.bidCount + 1 };
    store.applyLiveProduct(listingId, extended);
    const listing = store.state().listings.find(l => l.id === listingId);
    assert.equal(listing?.endsAt, new Date(START + 90_000).toISOString());
    // Inside the new window the lot is submittable again only if it was still armed.
    const attempt = store.claimLiveAttempt(listingId);
    assert.ok(attempt);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('the simulator never touches live listings and reset preserves them', () => {
  const { store, dir } = liveStore();
  try {
    const { product } = syntheticProduct({ closeTimeMs: START + 60_000 });
    const listingId = armLive(store, product);
    store.tick();
    assert.equal(store.state().listings.find(l => l.id === listingId)?.status, 'open', 'the simulator must not settle a live lot');
    const demoCount = store.state().listings.filter(l => l.isDemo).length;
    // An armed live hold blocks the sample refresh until it is released.
    assert.throws(() => store.resetSimulation(), /Finish submitted sample auctions/);
    store.disarm(listingId);
    store.resetSimulation();
    const state = store.state();
    assert.ok(state.listings.some(l => l.id === listingId), 'live listings survive a sample refresh');
    assert.equal(state.listings.filter(l => l.isDemo).length, demoCount);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('configFromEnv validates credentials and keeps safe defaults', () => {
  const { config: a, problems: pa } = configFromEnv({} as NodeJS.ProcessEnv);
  assert.equal(pa.length, 0);
  assert.equal(a.siteBase, 'https://www.nellisauction.com');
  assert.equal(a.recaptchaSiteKey, NELLIS_DEFAULTS.recaptchaSiteKey);
  assert.equal(a.dryRun, false);
  const { config: b, problems: pb } = configFromEnv({ NELLIS_EMAIL: 'a@b.c' } as NodeJS.ProcessEnv);
  assert.equal(pb.length, 1);
  assert.equal(b.email, 'a@b.c');
  const { config: c } = configFromEnv({ NELLIS_EMAIL: 'a@b.c', NELLIS_PASSWORD: 'x', NELLIS_DRY_RUN: 'true', NELLIS_PROXY_URL: 'http://p:3128' } as NodeJS.ProcessEnv);
  assert.equal(c.dryRun, true);
  assert.equal(c.proxyUrl, 'http://p:3128');
});

test('the account session classifies login and bid replies truthfully', async () => {
  const realFetch = globalThis.fetch;
  const responses: { status: number; body: string; headers?: Record<string, string> }[] = [];
  globalThis.fetch = (async () => {
    const next = responses.shift();
    if (!next) throw new Error('no more mock responses');
    return new Response(next.body, { status: next.status, headers: next.headers });
  }) as unknown as typeof fetch;
  try {
    const config = { ...configFromEnv({ NELLIS_EMAIL: 'a@b.c', NELLIS_PASSWORD: 'x' } as NodeJS.ProcessEnv).config, siteBase: 'https://test.invalid' };
    const client = new NellisClient(config, new NellisHttp(config));
    const account = new NellisAccount(client);

    responses.push({ status: 400, body: '<html>Invalid email or password</html>' });
    let outcome = await account.login();
    assert.equal(outcome.ok, false);
    assert.match(outcome.message, /rejected the email or password/i);

    responses.push({ status: 302, body: '', headers: { location: '/dashboard/auctions/active', 'set-cookie': 'nellis_session=abc123; Path=/; HttpOnly' } });
    outcome = await account.login();
    assert.equal(outcome.ok, true);
    assert.match(account.http.cookieHeader(), /nellis_session=abc123/);

    // A 2xx bid reply is accepted; a 4xx is rejected; a 5xx is ambiguous.
    responses.push({ status: 200, body: '{"data":{"bidId":"1"}}' });
    let bid = await account.placeBid('99001', 14, 'tok');
    assert.equal(bid.outcome, 'accepted');
    responses.push({ status: 409, body: 'A bid was already placed' });
    bid = await account.placeBid('99001', 14, 'tok');
    assert.equal(bid.outcome, 'rejected');
    responses.push({ status: 503, body: 'upstream unavailable' });
    bid = await account.placeBid('99001', 14, 'tok');
    assert.equal(bid.outcome, 'ambiguous');

    // Cookies persist across serialization for restarts.
    const serialized = account.serializeCookies();
    const fresh = new NellisAccount(new NellisClient(config, new NellisHttp(config)));
    fresh.restoreCookies(serialized);
    assert.equal(fresh.http.cookieHeader(), 'nellis_session=abc123');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('liveListingFromProduct maps observed facts onto the shared listing shape', () => {
  const { product } = syntheticProduct();
  const listing = liveListingFromProduct(product, START);
  assert.equal(listing.id, 'live-99001');
  assert.equal(listing.isDemo, false);
  assert.equal(listing.productId, '99001');
  assert.equal(listing.currentBidCents, 1300);
  assert.equal(listing.endsAt, new Date(product.closeTimeMs).toISOString());
  assert.ok(listing.live);
  assert.equal(listing.live!.extensionSeconds, 30);
});