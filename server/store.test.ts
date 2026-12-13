import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allInCost } from './domain.js';
import { Store } from './store.js';

const START = Date.parse('2026-12-12T12:00:00Z');
const FIRST = 'demo-espresso';
const SECOND = 'demo-headphones';

function configure(store: Store, amount = 50_000) {
  store.updateSettings({ pickupLocations: ['North Las Vegas'], taxRateBps: 825 });
  store.replenish(amount);
  store.addWatch(FIRST);
}

function search(store: Store, name = 'Espresso') {
  store.addSearch({ name, keywords: 'espresso', maxBidCents: null, conditions: [], enabled: true });
}

test('independent database connections cannot overcommit the shared pool', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bidwatch-budget-'));
  const path = join(dir, 'state.sqlite');
  const first = new Store(path, { now: () => START });
  const second = new Store(path, { now: () => START });
  try {
    configure(first, 30_000);
    second.addWatch(SECOND);
    first.arm(FIRST, 20_000);
    assert.throws(() => second.arm(SECOND, 20_000), /not enough uncommitted/);
    assert.equal(second.state().pool.reservedCents, 20_000);
    assert.equal(second.state().pool.availableCents, 10_000);
    assert.equal(second.state().watches.find(w => w.listingId === SECOND)?.status, 'watching');
    assert.throws(() => first.arm(FIRST, 20_000), /already approved/);
    first.disarm(FIRST);
    second.arm(SECOND, 20_000);
    assert.equal(first.state().pool.reservedCents, 20_000);
    assert.equal(first.state().pool.availableCents, 10_000);
  } finally { first.close(); second.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('approval requires pickup and tax setup and holds tax constant while reserved', () => {
  const store = new Store(':memory:', { now: () => START });
  try {
    store.replenish(50_000); store.addWatch(FIRST);
    assert.throws(() => store.arm(FIRST, 20_000), /pickup location/);
    store.updateSettings({ pickupLocations: ['North Las Vegas'] });
    assert.throws(() => store.arm(FIRST, 20_000), /tax rate/);
    store.updateSettings({ taxRateBps: 825 });
    store.arm(FIRST, 20_000);
    assert.throws(() => store.updateSettings({ taxRateBps: 900 }), /tax rate/);
    assert.equal(store.state().settings.taxRateBps, 825);
    store.disarm(FIRST);
    store.updateSettings({ taxRateBps: 900 });
    assert.equal(store.state().pool.reservedCents, 0);
    assert.equal(store.state().settings.taxRateBps, 900);
  } finally { store.close(); }
});

test('removing pickup permission disarms only bids that have not been submitted', () => {
  const store = new Store(':memory:', { now: () => START });
  try {
    configure(store);
    store.arm(FIRST, 20_000);
    store.updateSettings({ pickupLocations: [] });
    assert.equal(store.state().watches[0].status, 'watching');
    assert.equal(store.state().pool.reservedCents, 0);
    store.updateSettings({ pickupLocations: ['North Las Vegas'] });
    store.arm(FIRST, 20_000);
    store.simulate(FIRST, 'closing_soon');
    store.updateSettings({ pickupLocations: [] });
    assert.equal(store.state().watches[0].status, 'submitted');
    assert.equal(store.state().pool.reservedCents, 20_000);
    assert.throws(() => store.disarm(FIRST), /already been submitted/);
    assert.throws(() => store.removeWatch(FIRST), /cannot be canceled/);
  } finally { store.close(); }
});

test('paused accepted proxy wins an equal-maximum tie and settles exactly once', () => {
  const store = new Store(':memory:', { now: () => START });
  try {
    configure(store);
    const cap = allInCost(6000, 825);
    store.arm(FIRST, cap);
    store.simulate(FIRST, 'closing_soon');
    assert.equal(store.state().listings[0].currentBidCents, 5900);
    store.updateSettings({ paused: true });
    store.simulate(FIRST, 'competing_bid');
    assert.equal(store.state().listings[0].currentBidCents, 6000);
    assert.equal(store.state().pool.reservedCents, cap);
    store.simulate(FIRST, 'close');
    assert.equal(store.state().watches[0].status, 'won');
    assert.equal(store.state().pool.spentCents, cap);
    assert.equal(store.state().pool.reservedCents, 0);
    store.tick(); store.tick();
    assert.throws(() => store.simulate(FIRST, 'close'), /already closed/);
    assert.equal(store.state().pool.spentCents, cap);
    assert.equal(store.state().pool.availableCents + cap, store.state().pool.fundedCents);
  } finally { store.close(); }
});

test('outbid submitted maximum keeps its reservation until a confirmed simulated loss', () => {
  const store = new Store(':memory:', { now: () => START });
  try {
    configure(store);
    const cap = allInCost(5900, 825);
    store.arm(FIRST, cap);
    store.simulate(FIRST, 'closing_soon');
    store.simulate(FIRST, 'competing_bid');
    assert.equal(store.state().listings[0].currentBidCents, 6000);
    assert.equal(store.state().pool.reservedCents, cap);
    assert.equal(store.state().watches[0].maxBidCents, 5900);
    store.simulate(FIRST, 'close');
    assert.equal(store.state().watches[0].status, 'lost');
    assert.equal(store.state().pool.reservedCents, 0);
    assert.equal(store.state().pool.spentCents, 0);
    assert.equal(store.state().pool.availableCents, 50_000);
  } finally { store.close(); }
});

test('late competing bids extend the authoritative deadline and keep liability active', () => {
  let now = START;
  const store = new Store(':memory:', { now: () => now });
  try {
    configure(store); store.arm(FIRST, 20_000); store.simulate(FIRST, 'closing_soon');
    const originalClose = Date.parse(store.state().listings[0].endsAt);
    now += 65_000;
    store.simulate(FIRST, 'competing_bid');
    assert.equal(Date.parse(store.state().listings[0].endsAt), originalClose + 30_000);
    now = originalClose + 1;
    store.tick();
    assert.equal(store.state().watches[0].status, 'submitted');
    assert.equal(store.state().pool.reservedCents, 20_000);
    now = originalClose + 30_001;
    store.tick();
    assert.equal(store.state().watches[0].status, 'won');
    assert.ok(store.state().pool.spentCents < 20_000);
    assert.equal(store.state().pool.reservedCents, 0);
  } finally { store.close(); }
});

test('pause prevents new submissions and releases unsubmitted reservations at auction end', () => {
  let now = START;
  const store = new Store(':memory:', { now: () => now });
  try {
    configure(store); store.updateSettings({ paused: true });
    store.arm(FIRST, 20_000); store.simulate(FIRST, 'closing_soon');
    assert.equal(store.state().watches[0].status, 'armed');
    assert.equal(store.state().watches[0].submittedAt, null);
    now += 91_000; store.tick();
    assert.equal(store.state().watches[0].status, 'skipped');
    assert.equal(store.state().pool.reservedCents, 0);
    assert.equal(store.state().pool.spentCents, 0);
  } finally { store.close(); }
});

test('restart preserves accepted maximum, reservation, and pause without submitting again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bidwatch-restart-'));
  const path = join(dir, 'state.sqlite');
  let store = new Store(path, { now: () => START });
  try {
    configure(store); store.arm(FIRST, 20_000); store.simulate(FIRST, 'closing_soon');
    store.updateSettings({ paused: true });
    const submittedAt = store.state().watches[0].submittedAt;
    store.close(); store = new Store(path, { now: () => START + 10_000 });
    store.tick();
    assert.equal(store.state().settings.paused, true);
    assert.equal(store.state().watches[0].submittedAt, submittedAt);
    assert.equal(store.state().pool.reservedCents, 20_000);
    assert.equal(store.state().activity.filter(e => e.title === 'Simulated maximum bid submitted').length, 1);
    store.simulate(FIRST, 'close');
    assert.equal(store.state().watches[0].status, 'won');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('uncertain submissions retain liability through closing and cannot be reset or removed', () => {
  let now = START;
  const store = new Store(':memory:', { now: () => now });
  try {
    configure(store); store.arm(FIRST, 20_000); store.simulate(FIRST, 'closing_soon');
    // Exercise a future live-adapter recovery state without any remote side effect.
    const row = store.db.prepare('SELECT body FROM app_state WHERE id = 1').get() as { body: string };
    const persisted = JSON.parse(row.body);
    persisted.watches[0].status = 'uncertain';
    store.db.prepare('UPDATE app_state SET body = ? WHERE id = 1').run(JSON.stringify(persisted));
    now += 91_000; store.tick();
    assert.equal(store.state().watches[0].status, 'uncertain');
    assert.equal(store.state().pool.reservedCents, 20_000);
    assert.equal(store.state().pool.spentCents, 0);
    assert.throws(() => store.disarm(FIRST));
    assert.throws(() => store.removeWatch(FIRST));
    assert.throws(() => store.resetSimulation());
  } finally { store.close(); }
});

test('saved searches deduplicate alerts and never arm lots or claim unconfigured email delivery', () => {
  const store = new Store(':memory:', { now: () => START });
  try {
    store.updateSettings({ pickupLocations: ['North Las Vegas'], email: 'owner@example.com', emailEnabled: true });
    search(store); store.tick(); store.tick();
    assert.equal(store.state().activity.filter(e => e.type === 'match').length, 1);
    assert.equal(store.state().watches.length, 0);
    assert.equal(store.state().emailStatus, 'unconfigured');
    assert.equal(store.claimEmail(), null);
    assert.ok(!store.state().activity.some(e => /email.*(?:sent|accepted)/i.test(e.title)));
  } finally { store.close(); }
});

test('email status reports failure separately from SMTP acceptance without retrying uncertain delivery', () => {
  const store = new Store(':memory:', { now: () => START, smtpReady: true });
  try {
    store.updateSettings({ pickupLocations: ['North Las Vegas'], email: 'owner@example.com', emailEnabled: true });
    search(store);
    const failed = store.claimEmail(); assert.ok(failed);
    assert.match(failed.subject, /simulation/);
    store.finishEmail(failed.id, false);
    assert.equal(store.claimEmail(), null);
    assert.ok(store.state().activity.some(e => e.title === 'Email delivery could not be confirmed'));
    assert.ok(!store.state().activity.some(e => e.title === 'Email accepted by your mail server'));
    search(store, 'Another matching search');
    const accepted = store.claimEmail(); assert.ok(accepted);
    store.finishEmail(accepted.id, true);
    assert.ok(store.state().activity.some(e => e.title === 'Email accepted by your mail server'));
    assert.equal(store.claimEmail(), null);
  } finally { store.close(); }
});

test('simulation reset blocks outstanding commitments and preserves funding, spending and preferences', () => {
  const store = new Store(':memory:', { now: () => START });
  try {
    configure(store); search(store); store.arm(FIRST, 20_000);
    assert.throws(() => store.resetSimulation(), /Finish submitted/);
    store.simulate(FIRST, 'closing_soon');
    assert.throws(() => store.resetSimulation(), /Finish submitted/);
    store.simulate(FIRST, 'close');
    const before = store.state();
    store.resetSimulation();
    const after = store.state();
    assert.deepEqual(after.pool, before.pool);
    assert.deepEqual(after.settings, before.settings);
    assert.deepEqual(after.searches, before.searches);
    assert.equal(after.watches.length, 0);
    assert.ok(after.listings.every(item => item.isDemo && item.status === 'open'));
  } finally { store.close(); }
});
